# AppAttestFPC: Sponsored Fee Payment with Device Attestation

## Overview

AppAttestFPC is a Fee Paying Contract (FPC) on Aztec that sponsors transaction fees for mobile users. Instead of requiring users to hold fee juice, the FPC pays fees on their behalf -- but only after verifying that the user was approved by a trusted backend through a multi-layer authentication chain that spans L1 Ethereum, an off-chain backend, and L2 Aztec.

The system binds every approval to a specific Aztec account, rate-limits users to 20 transactions per day, and uses on-chain nullifiers to prevent any approval from being replayed.

---

## Table of Contents

- [Architecture](#architecture)
- [The Authentication Chain](#the-authentication-chain)
  - [Layer 1: Device Identity (P256)](#layer-1-device-identity-p256--apple-app-attest)
  - [Layer 2: Backend Approval (Schnorr)](#layer-2-backend-approval-schnorr--grumpkin)
  - [Layer 3: On-Chain Verification (Noir)](#layer-3-on-chain-verification--nullifier-noir--appattestfpc)
- [Data Formats](#data-formats)
- [Domain Separators](#domain-separators)
- [Contracts & Code Reference](#contracts--code-reference)
  - [L1: EnrollmentPortal (Solidity)](#l1-enrollmentportal-solidity)
  - [L2: AppAttestFPC (Noir)](#l2-appattestfpc-noir)
  - [L2: app_attest_lib (Noir)](#l2-app_attest_lib-noir)
  - [Backend: AppAttestService](#backend-appattestservice)
  - [Backend: ApprovalSigner](#backend-approvalsigner)
  - [Backend: Apple Attestation Verifier](#backend-apple-attestation-verifier)
  - [Backend: EnrollmentPortalClient](#backend-enrollmentportalclient)
  - [Backend: Rate Limiter](#backend-rate-limiter)
  - [Client: AppAttestFeePaymentMethod](#client-appattestfeepaymentmethod)
- [API Endpoints](#api-endpoints)
- [Integration Test Walkthrough](#integration-test-walkthrough)
- [Security Analysis](#security-analysis)
- [Test Fixture Generation](#test-fixture-generation)
- [Deployment & Configuration](#deployment--configuration)
- [File Map](#file-map)

---

## Architecture

```
Mobile Device                Backend                    L1 Ethereum              L2 Aztec
=============                =======                    ===========              ========
                                                        EnrollmentPortal         AppAttestFPC
                                                        - P256 pubkeys           - Backend Schnorr pubkey
                                                        - tpkMHash               - Nullifier set
                                                        - enrollment status      - Fee juice balance

1. Enrollment (one-time)
   Device attestation -----> Verify attestation
                             Store P256 pubkey -------> enrollUser(userIdHash,
                                                          p256PubkeyX/Y,
                                                          tpkMHash)

2. Transaction approval (per-tx)
   P256 sign(preimage) ----> Verify P256 sig
                             via L1 lookup
                             Rate limit check
                             Schnorr sign ----------->
                                                     <-- approval {sig, date,
                                                          txIndex, userIdHash}

3. Transaction submission
   Build tx with                                         fee_entrypoint_private()
   AppAttestFeePaymentMethod --------------------------> - Derive tpkMHash from msg_sender
                                                         - Verify Schnorr signature
                                                         - Push nullifier
                                                         - set_as_fee_payer()
```

### How it works in plain english

1. **Once**: The user's device goes through Apple App Attest enrollment. The backend stores the device's P256 public key on an L1 Ethereum contract alongside the user's Aztec identity (`tpkMHash`).

2. **Per transaction**: The mobile app P256-signs a preimage containing the user's identity and a date+index pair. The backend verifies this signature against the L1-stored public key, checks rate limits, and Schnorr-signs an approval message.

3. **On-chain**: The user submits their transaction with the approval attached as a fee payment method. The Noir FPC contract independently derives the user's `tpkMHash` from `msg_sender()`, verifies the Schnorr signature, emits a nullifier for replay protection, and pays the fee from its own balance.

---

## The Authentication Chain

There are **three distinct signature/verification layers**, each serving a different purpose.

### Layer 1: Device Identity (P256 / Apple App Attest)

**Purpose**: Prove the request comes from a genuine, enrolled Apple device.

**Where verified**: Backend only (`AppAttestService.approveTransaction`)

During enrollment, Apple's App Attest flow produces a P256 keypair bound to the device's Secure Enclave. The public key is stored on the L1 `EnrollmentPortal` contract along with the user's `tpkMHash`.

For each transaction, the device signs a P256 signature over a 70-byte preimage:

```
SHA256(userIdHash[32] || tpkMHash[32] || date[4 BE] || txIndex[2 BE])
```

The backend reconstructs this preimage, retrieves the device's P256 public key from L1, and verifies the signature. This proves:
- The request comes from the enrolled device (Secure Enclave binding)
- The request is bound to a specific Aztec account (`tpkMHash`)
- The request is bound to a specific time window (`date + txIndex`)

### Layer 2: Backend Approval (Schnorr / Grumpkin)

**Purpose**: Certify that the user passed all off-chain checks (enrollment, P256 verification, rate limiting).

**Where**: Backend signs (`ApprovalSigner`), Noir contract verifies (`app_attest_lib`)

After P256 verification passes, the backend Schnorr-signs the approval:

```
hash = Poseidon2WithSeparator([date, txIndex, userIdHash, tpkMHash], 421)
signature = Schnorr.sign(hash.toBeBytes(), backendPrivateKey)
```

The Schnorr key is a Grumpkin curve key -- the same curve used natively in Aztec's proving system, making verification efficient inside Noir circuits.

**Why `tpkMHash` is in the signed message**: This binds the approval to a specific Aztec account. Without this, an attacker who intercepts an approval could use it from a different account. The FPC contract independently derives `tpkMHash` from `msg_sender()` and includes it when verifying the signature, so a mismatched account causes verification failure.

### Layer 3: On-Chain Verification + Nullifier (Noir / AppAttestFPC)

**Purpose**: Independently verify the backend's approval and prevent replay.

**Where**: `AppAttestFPC.fee_entrypoint_private` (Noir private function)

The contract performs three critical operations:

**1. Derives `tpkMHash` independently from `msg_sender()`** -- it does NOT trust any user-supplied value:

```noir
let tpk_m: TpkM = get_public_keys(self.msg_sender()).tpk_m;
let tpk_m_hash = Poseidon2::hash([tpk_m.inner.x, tpk_m.inner.y], 2);
```

**2. Verifies the Schnorr signature** over `Poseidon2(date, tx_index, user_id_hash, tpk_m_hash)` using the backend's public key stored in immutable contract storage.

**3. Emits a nullifier** derived from the same approval fields:

```noir
let nullifier = poseidon2_hash_with_separator(
    [date as Field, tx_index as Field, uid_field, tpk_m_hash],
    420,  // DOM_SEP__APP_ATTEST_NULLIFIER
);
self.context.push_nullifier(nullifier);
```

The Aztec protocol enforces nullifier uniqueness globally -- if the same nullifier appears in two transactions, the second is rejected by the protocol. No explicit "check if exists" is needed in the contract.

---

## Data Formats

### P256 Preimage (70 bytes)

Built by the mobile device and reconstructed by the backend for P256 signature verification.

```
Offset  Size    Field           Encoding
───────────────────────────────────────────
0       32      userIdHash      SHA256(P256 uncompressed pubkey)
32      32      tpkMHash        Poseidon2(tpkM.x, tpkM.y) as BE bytes
64      4       date            YYYYMMDD as u32, big-endian
68      2       txIndex         0-based u16, big-endian
```

### Schnorr Approval Hash

Computed identically by the backend (`ApprovalSigner`) and the Noir contract (`app_attest_lib`).

```
hash = Poseidon2WithSeparator(
    [date as Field, txIndex as Field, userIdHash as Field, tpkMHash as Field],
    421  // DOM_SEP__APP_ATTEST_APPROVAL
)
```

The hash is converted to `[u8; 32]` big-endian before Schnorr signing/verification.

### Nullifier

```
nullifier = Poseidon2WithSeparator(
    [date as Field, txIndex as Field, userIdHash as Field, tpkMHash as Field],
    420  // DOM_SEP__APP_ATTEST_NULLIFIER
)
```

Same inputs as the approval hash, different domain separator. This ensures the nullifier is unique per approval but cannot collide with the approval hash.

### ApproveResponse (Backend -> Client)

```json
{
  "signature": "<base64, 64 bytes>",
  "date": 20260309,
  "txIndex": 0,
  "userIdHash": "<hex, 32 bytes>"
}
```

---

## Domain Separators

Two Poseidon2 domain separators prevent cross-purpose hash collisions:

| Separator | Value | Purpose |
|-----------|-------|---------|
| `DOM_SEP__APP_ATTEST_APPROVAL` | `421` | Schnorr signature preimage hash |
| `DOM_SEP__APP_ATTEST_NULLIFIER` | `420` | Replay protection nullifier |

Both use `poseidon2_hash_with_separator` (Noir) or `poseidon2HashWithSeparator` (TypeScript) with the same four-element input array `[date, txIndex, userIdHash, tpkMHash]`.

---

## Contracts & Code Reference

### L1: EnrollmentPortal (Solidity)

**File**: `packages/l1-bridge/contracts/EnrollmentPortal.sol`

A registry on L1 Ethereum that maps device identity hashes to their P256 public keys and Aztec account identity.

```solidity
struct Enrollment {
    bool active;
    uint64 enrolledAt;
    uint64 expiresAt;     // 0 = no expiry (v1)
    bytes32 p256PubkeyX;  // P256 public key X coordinate
    bytes32 p256PubkeyY;  // P256 public key Y coordinate
    bytes32 tpkMHash;     // Poseidon2(tpkM.x, tpkM.y) -- Aztec account identity
}
```

**Key functions**:

| Function | Access | Description |
|----------|--------|-------------|
| `enrollUser(userIdHash, pubkeyX, pubkeyY, tpkMHash, attestationData)` | Admin only | Creates or updates an enrollment |
| `revokeUser(userIdHash)` | Admin only | Sets `active = false` |
| `isEnrolledUser(userIdHash)` | View | Returns `true` if active |
| `getEnrollment(userIdHash)` | View | Returns full `Enrollment` struct |

**Events**: `UserEnrolled(bytes32 indexed userIdHash)`, `UserRevoked(bytes32 indexed userIdHash)`

The contract is currently admin-controlled (the backend calls `enrollUser` after verifying Apple attestation). In production, attestation verification could be moved on-chain.

---

### L2: AppAttestFPC (Noir)

**File**: `packages/aztec-contracts/contracts/fee_paying/app_attest_fpc/src/main.nr`

The Aztec L2 contract that verifies backend approvals and pays transaction fees.

**Storage**:

```noir
struct Storage<Context> {
    backend_pub_key: PublicImmutable<SchnorrPubkey, Context>,
}
```

The backend's Schnorr public key (Grumpkin point, x and y Fields) is set at deployment and cannot be changed.

**Constructor**:

```noir
#[external("public")]
#[initializer]
fn constructor(backend_pub_key: SchnorrPubkey) {
    self.storage.backend_pub_key.initialize(backend_pub_key);
}
```

**`fee_entrypoint_private`** -- the main entry point, called by `AppAttestFeePaymentMethod`:

```noir
#[external("private")]
#[allow_phase_change]
fn fee_entrypoint_private(
    max_fee: u128,
    nonce: Field,
    signature: [u8; 64],
    date: u32,
    tx_index: u16,
    user_id_hash: [u8; 32],
)
```

Step by step:

1. **Derive `tpk_m_hash`** from `msg_sender()`:
   ```noir
   let tpk_m: TpkM = get_public_keys(self.msg_sender()).tpk_m;
   let tpk_m_hash = Poseidon2::hash([tpk_m.inner.x, tpk_m.inner.y], 2);
   ```
   This is the critical security step -- the contract trusts no user input for account identity.

2. **Read backend public key** from storage and convert to `EmbeddedCurvePoint`.

3. **Verify Schnorr signature** via `verify_app_attest_approval()` from the library.

4. **Compute and push nullifier**:
   ```noir
   let nullifier = poseidon2_hash_with_separator(
       [date as Field, tx_index as Field, uid_field, tpk_m_hash],
       DOM_SEP__APP_ATTEST_NULLIFIER,  // 420
   );
   self.context.push_nullifier(nullifier);
   ```

5. **Pay fees and end setup**:
   ```noir
   self.context.set_as_fee_payer();
   self.context.end_setup();
   ```

---

### L2: app_attest_lib (Noir)

**File**: `packages/aztec-contracts/contracts/libs/app_attest_lib/src/lib.nr`

Shared Noir library containing the signature verification logic.

**Constants**:
```noir
global MAX_DAILY_TX: u16 = 20;
global DOM_SEP__APP_ATTEST_APPROVAL: u32 = 421;
```

**`SchnorrPubkey` struct**:
```noir
#[derive(Serialize, Deserialize, Packable, Eq)]
pub struct SchnorrPubkey {
    pub x: Field,
    pub y: Field,
}
```

**`verify_app_attest_approval`**:

```noir
pub fn verify_app_attest_approval(
    backend_pub_key: EmbeddedCurvePoint,
    signature: [u8; 64],
    date: u32,
    tx_index: u16,
    user_id_hash: [u8; 32],
    tpk_m_hash: [u8; 32],
)
```

Steps:
1. Assert `tx_index < MAX_DAILY_TX` (20)
2. Convert `user_id_hash` and `tpk_m_hash` from `[u8; 32]` to `Field` (big-endian)
3. Compute `Poseidon2WithSeparator([date, tx_index, uid_field, tpk_field], 421)`
4. Convert hash `Field` to `[u8; 32]` big-endian
5. Verify Schnorr signature: `schnorr::verify_signature(backend_pub_key, signature, hash)`

**`bytes32_to_field`** -- utility to convert `[u8; 32]` to `Field`:
```noir
pub fn bytes32_to_field(bytes: [u8; 32]) -> Field {
    let mut result: Field = 0;
    for i in 0..32 {
        result = result * 256 + bytes[i] as Field;
    }
    result
}
```

**Noir tests**: 7 test cases in `src/tests/happyPath.nr` using auto-generated fixtures from `src/tests/utils.nr`:

| Test | Expected |
|------|----------|
| `test_valid_approval` | Pass (index 0) |
| `test_valid_mid_index` | Pass (index 10) |
| `test_index_at_limit` | Pass (index 19) |
| `test_index_over_limit` | Fail: "tx_index exceeds daily limit" |
| `test_wrong_key` | Fail: "invalid backend signature" |
| `test_tampered_date` | Fail: "invalid backend signature" |
| `test_tampered_index` | Fail: "invalid backend signature" |

---

### Backend: AppAttestService

**File**: `packages/backend/fees/src/appAttest/appAttestService.ts`

The main orchestrator that coordinates enrollment and approval. It has two operational modes:

**Mode 1: In-memory enrollment** (development/backward compat)
- `attestDevice()` verifies Apple attestation, stores user in a `Map`
- `approveTransaction()` checks the in-memory map

**Mode 2: L1 enrollment** (production)
- Requires an `EnrollmentPortalClient` at construction
- `approveTransaction()` reads enrollment from L1, verifies P256 signature

**`attestDevice(attestationObjectBase64, challengeBase64)`**:
1. Base64-decode inputs
2. Call `verifyAppleAttestation()` -- CBOR parse, verify cert chain, verify nonce, extract P256 pubkey
3. Compute `userIdHashHex = SHA256(publicKey).hex()`
4. Store in `enrolledUsers` map
5. Return `{ userIdHash }`

**`approveTransaction(userIdHashHex, tpkMHashHex, p256SignatureHex?)`**:

With L1 enrollment client:
1. Call `enrollmentClient.getEnrollment()` -- reads L1 contract
2. Check `enrollment.active`
3. Build 70-byte P256 preimage: `userIdHash(32) || tpkMHash(32) || date(4 BE) || txIndex(2 BE)`
4. SHA256 hash the preimage
5. Reconstruct uncompressed P256 pubkey from enrollment's `p256PubkeyX/Y`
6. Verify P256 signature: `p256.verify(sigBytes, hash, pubkeyUncompressed)`
7. Check rate limit via `checkUserRateLimit()`
8. Schnorr-sign: `signer.signApproval(date, txIndex, userIdHash, tpkMHash)`
9. Return `{ signature (base64), date, txIndex, userIdHash }`

Without L1 client (fallback):
1. Check in-memory `enrolledUsers` map
2. Check rate limit
3. Schnorr-sign
4. Return approval

---

### Backend: ApprovalSigner

**File**: `packages/backend/fees/src/appAttest/approvalSigner.ts`

Wraps a Grumpkin Schnorr private key and produces signatures that match the Noir contract's verification.

```typescript
class ApprovalSigner {
    constructor(privateKeyBytes: Buffer)     // 32-byte Grumpkin scalar
    getPublicKey(): { x: Buffer, y: Buffer } // Grumpkin point coordinates
    signApproval(date, txIndex, userIdHash, tpkMHash): Buffer // 64-byte signature
}
```

**Hash computation** (must exactly match `lib.nr`):

```typescript
static async computeApprovalHash(date, txIndex, userIdHash, tpkMHash) {
    const uidField = Fr.fromBufferReduce(Buffer.from(userIdHash))
    const hashFr = await poseidon2HashWithSeparator(
        [BigInt(date), BigInt(txIndex), uidField, tpkMHash],
        421, // DOM_SEP_APP_ATTEST_APPROVAL
    )
    return hashFr.toBuffer() // 32-byte BE
}
```

The signature is produced by `schnorr.constructSignature(hash, privateKey)` and is 64 bytes.

---

### Backend: Apple Attestation Verifier

**File**: `packages/backend/fees/src/appAttest/appleAttestVerifier.ts`

Verifies genuine Apple App Attest attestation objects. This is only used during initial device enrollment.

**`verifyAppleAttestation(attestationObjectCbor, challenge, config)`**:

1. **CBOR-decode** the attestation object: extracts `fmt`, `attStmt`, `authData`
2. **Assert format**: `fmt === "apple-appattest"`
3. **Verify certificate chain**: leaf -> intermediate -> trusted root via `verifyCertificateChain()`
4. **Compute expected nonce**: `SHA256(authData || SHA256(challenge))`
5. **Extract actual nonce** from leaf cert's Apple extension (OID `1.2.840.113635.100.8.2`)
6. **Compare nonces**: constant-time byte comparison
7. **Extract P256 public key** from leaf certificate
8. **Parse authData** and verify: rpIdHash, signCount (must be 0), AAGUID, credentialId (must equal `SHA256(publicKey)`)

Returns `{ deviceId: SHA256(publicKey), publicKey: Uint8Array(65) }`.

**Certificate chain utilities** are in `packages/backend/shared/crypto/certChain.ts`:
- `verifyCertificateChain()` -- verifies each cert is signed by the next, last signed by trusted root
- `verifyCertificateSignature()` -- ECDSA-SHA256 over P-256 signature verification
- `extractPublicKey()` -- extracts raw EC point from SPKI DER
- `extractExtension()` -- finds extension by OID in X.509 cert

---

### Backend: EnrollmentPortalClient

**File**: `packages/backend/fees/src/appAttest/enrollmentPortalClient.ts`

Reads enrollment data from the L1 `EnrollmentPortal` contract using viem.

```typescript
class EnrollmentPortalClient {
    constructor(publicClient: PublicClient, portalAddress: Address)
    isEnrolled(userIdHash: `0x${string}`): Promise<boolean>
    getEnrollment(userIdHash: `0x${string}`): Promise<Enrollment | null>
}
```

The `Enrollment` interface mirrors the Solidity struct:

```typescript
interface Enrollment {
    active: boolean
    enrolledAt: bigint
    expiresAt: bigint
    p256PubkeyX: `0x${string}`
    p256PubkeyY: `0x${string}`
    tpkMHash: `0x${string}`
}
```

---

### Backend: Rate Limiter

**File**: `packages/backend/fees/src/appAttest/rateLimiter.ts`

In-memory rate limiter that enforces 20 transactions per user per 24-hour rolling window.

```typescript
function checkUserRateLimit(userIdHashHex: string): number | null
```

- Returns the next `txIndex` (0-19) if the user is within their limit
- Returns `null` if the user has exhausted their 20 daily transactions
- Auto-resets after 24 hours
- Periodic cleanup runs every 24 hours to remove expired entries

The rate limit is enforced both in the backend (via this function) and in the Noir contract (via `assert(tx_index < MAX_DAILY_TX)`). The backend limit prevents wasted computation; the contract limit prevents a compromised backend from issuing more than 20 approvals per user per day.

---

### Client: AppAttestFeePaymentMethod

**File**: `packages/aztec-contracts/src/feePaymentMethod/app_attest_fee_payment_method.ts`

Implements the `FeePaymentMethod` interface to attach AppAttest approvals to Aztec transactions.

```typescript
class AppAttestFeePaymentMethod implements FeePaymentMethod {
    constructor(
        paymentContract: AztecAddress,  // Deployed AppAttestFPC address
        gasSettings: GasSettings,
        signature: number[],            // 64-byte Schnorr signature
        date: number,                   // YYYYMMDD
        txIndex: number,                // 0-based
        userIdHash: number[],           // 32-byte SHA256
    )
}
```

**`getExecutionPayload()`** builds a `FunctionCall` to `fee_entrypoint_private` with the Noir function signature:

```
fee_entrypoint_private(u128,Field,[u8;64],u32,u16,[u8;32])
```

The args are spread as: `[feeLimit, nonce, ...signature, date, txIndex, ...userIdHash]`.

**Usage**:

```typescript
const approval = await backend.approveTransaction(userIdHash, tpkMHash, p256Sig)

const paymentMethod = new AppAttestFeePaymentMethod(
    fpcAddress,
    gasSettings,
    Array.from(Buffer.from(approval.signature, "base64")),
    approval.date,
    approval.txIndex,
    Array.from(Buffer.from(approval.userIdHash, "hex")),
)

await contract.methods.someMethod(...).send({
    fee: { paymentMethod }
})
```

---

## API Endpoints

The backend exposes two endpoints under `/fees/api/app-attest/`, enabled when `APP_ATTEST_SIGNING_KEY` is set.

### POST `/fees/api/app-attest/attest`

Enroll a device by verifying its Apple App Attest attestation.

**Request**:
```json
{
    "attestationObject": "<base64-encoded CBOR>",
    "challenge": "<base64-encoded challenge>"
}
```

**Response** (200):
```json
{
    "userIdHash": "<hex, 64 chars>"
}
```

**Errors**: `400` (missing fields), `500` (verification failed)

### POST `/fees/api/app-attest/approve`

Approve a transaction for an enrolled user.

**Request**:
```json
{
    "userIdHash": "<hex, 64 chars>",
    "tpkMHash": "<hex, 64 chars>",
    "p256Signature": "<hex, 128 chars>"
}
```

**Response** (200):
```json
{
    "signature": "<base64, 88 chars>",
    "date": 20260309,
    "txIndex": 0,
    "userIdHash": "<hex, 64 chars>"
}
```

**Errors**:
| Status | Condition |
|--------|-----------|
| `400` | Missing `userIdHash` |
| `401` | Invalid P256 signature |
| `404` | User not enrolled |
| `429` | Daily transaction limit exceeded (20/day) |
| `500` | Internal error |

---

## Integration Test Walkthrough

**File**: `packages/backend/fees/test/appAttest/appAttestFPC.integration.test.ts`

The integration test exercises the complete cross-chain pipeline. Requires a running Aztec sandbox + Anvil.

### Setup Phase

1. Connect to Aztec sandbox and Anvil
2. Create test Schnorr accounts on Aztec
3. Generate a P256 keypair (simulating an Apple device)
4. Compute `userIdHash = SHA256(P256 uncompressed pubkey)`
5. Derive `tpkMHash = Poseidon2(tpkM.x, tpkM.y)` from the deployer account's keys

### Step 1: Deploy EnrollmentPortal to L1

The Solidity contract is deployed to Anvil. The test user is enrolled:

```typescript
enrollUser(userIdHash, p256PubkeyX, p256PubkeyY, tpkMHash, "0x")
```

### Step 2: Deploy AppAttestFPC to Aztec

The backend's Schnorr public key is stored immutably:

```typescript
AppAttestFPCContract.deploy(wallet, artifact, { x: pubKeyX, y: pubKeyY })
```

### Step 3: Fund the FPC with Fee Juice

Fee juice is bridged from L1 to L2 via `L1FeeJuicePortalManager`, then claimed into the FPC's public balance. The FPC needs fee juice to pay fees on behalf of users.

### Step 4: First Transaction (txIndex=0)

**Client side** (simulating mobile):
```typescript
// Build 70-byte P256 preimage
const preimage = Buffer.alloc(70)
Buffer.from(userIdHashHex, "hex").copy(preimage, 0)
Buffer.from(tpkMHashHex, "hex").copy(preimage, 32)
preimage.writeUInt32BE(date, 64)
preimage.writeUInt16BE(0, 68)

const hash = SHA256(preimage)
const p256Sig = p256.sign(hash, p256PrivKey)
```

**Backend side** (`AppAttestService.approveTransaction`):
1. Reads enrollment from L1 via `EnrollmentPortalClient.getEnrollment(userIdHash)`
2. Reconstructs P256 preimage and verifies signature against enrolled public key
3. Checks rate limit (returns `txIndex=0`)
4. Schnorr-signs: `Poseidon2WithSeparator([date, 0, userIdHash, tpkMHash], 421)`
5. Returns `{ signature, date, txIndex: 0, userIdHash }`

**Transaction submission**:
```typescript
const paymentMethod = new AppAttestFeePaymentMethod(
    fpcAddress, gasSettings, signatureBytes, date, txIndex, userIdHashBytes
)
await deployTestToken(wallet, ..., { fee: { paymentMethod } })
```

**On-chain** (`AppAttestFPC.fee_entrypoint_private`):
1. Derives `tpk_m_hash` from `msg_sender()`
2. Reads backend public key from storage
3. Calls `verify_app_attest_approval()` -- asserts `tx_index < 20`, verifies Schnorr
4. Computes nullifier `Poseidon2WithSeparator([date, 0, uid, tpk_m_hash], 420)`
5. Pushes nullifier
6. Sets as fee payer, ends setup

### Steps 5-6: Subsequent Transactions (txIndex=1, 2)

Same flow with incrementing `txIndex`. Each produces a unique nullifier.

### Step 7: Replay Attack Rejected

The test resubmits the approval from Step 6 (same signature, date, txIndex, userIdHash) in a new transaction:

```typescript
const paymentMethod = approvalToPaymentMethod(lastApproval, fpcAddress, gasSettings)
await expect(
    tokenContract.methods.transfer_private_to_private(...)
        .send({ fee: { paymentMethod } })
).rejects.toThrow()
```

The FPC computes the same nullifier as Step 6. The Aztec protocol detects the duplicate and rejects the transaction.

### Step 8: Fee Juice Consumed

Confirms the FPC's fee juice balance decreased, proving it successfully paid fees.

---

## Security Analysis

### Threat Model

| Threat | Mitigation |
|--------|------------|
| **Signature replay** | On-chain nullifier from `Poseidon2(date, txIndex, uid, tpkMHash)` with separator 420 -- protocol rejects duplicate nullifiers |
| **Cross-account theft** | `tpkMHash` derived on-chain from `msg_sender()` and included in signed message -- approval is bound to one Aztec account |
| **Rate limit bypass** | Backend enforces 20 tx/day per user; contract independently asserts `tx_index < 20` |
| **Forged approval** | Schnorr signature verified against immutable backend public key stored at deploy time |
| **Unenrolled device** | Backend checks L1 enrollment before signing; P256 signature proves device identity |
| **Backend key compromise** | Backend key is immutable in the contract -- requires redeployment to rotate |
| **Hash collision** | Different domain separators (420 vs 421) prevent nullifier/approval hash collision |
| **Tampered approval fields** | Any change to date, txIndex, or userIdHash invalidates the Schnorr signature |

### Trust Assumptions

1. **The backend private key is secure.** If compromised, an attacker can forge approvals for any enrolled user (limited to 20/day by the on-chain check). Mitigation: the key is immutable, so a compromised key requires a new FPC deployment.

2. **The L1 EnrollmentPortal admin is trusted.** The admin can enroll arbitrary P256 public keys. In production, this should be the backend's address, and enrollment should only happen after Apple attestation verification.

3. **Apple's Secure Enclave is trusted.** The P256 private key is assumed to be non-extractable. If the Secure Enclave is compromised, device attestation provides no protection.

4. **The Aztec protocol enforces nullifier uniqueness.** This is a core protocol guarantee, not something the contract needs to verify.

---

## Test Fixture Generation

### Noir Test Fixtures

Two scripts generate and sync Schnorr signature test fixtures for the Noir library:

**1. Generate fixtures** (`packages/aztec-contracts/scripts/generate-app-attest-fixtures.mjs`):

```bash
cd packages/aztec-contracts
npx tsx scripts/generate-app-attest-fixtures.mjs
```

Produces 7 JSON fixtures in `test/app-attest/debug-app-attest-*.json`:
- `valid` -- happy path (index 0)
- `valid_mid_index` -- index 10
- `index_at_limit` -- index 19 (MAX-1, should pass)
- `index_over_limit` -- index 20 (should fail)
- `wrong_key` -- valid signature, wrong verification key
- `tampered_date` -- signed date 20260309, passed date 20260310
- `tampered_index` -- signed index 5, passed index 0

**2. Sync to Noir** (`packages/aztec-contracts/scripts/sync-app-attest-to-noir.mjs`):

```bash
npx tsx scripts/sync-app-attest-to-noir.mjs
```

Converts JSON fixtures into Noir helper functions in `contracts/libs/app_attest_lib/src/tests/utils.nr`. Each function returns an `AppAttestInput` struct ready for test consumption.

### Apple Attestation Test Fixtures

**Script**: `packages/backend/fees/scripts/generateTestCertChain.ts`

```bash
npx tsx packages/backend/fees/scripts/generateTestCertChain.ts
```

Generates self-signed P256 certificate chains that simulate Apple App Attest:
- `test-root-ca.json` -- DER-encoded root CA
- `test-attestation-valid.json` -- valid attestation with correct nonce
- `test-attestation-wrong-nonce.json` -- wrong challenge/nonce
- `test-attestation-bad-chain.json` -- leaf signed by wrong CA

---

## Deployment & Configuration

### Backend Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `APP_ATTEST_SIGNING_KEY` | Yes (to enable) | 32-byte hex Grumpkin private key for Schnorr signing |
| `APP_ATTEST_ROOT_CA_PATH` | No | Path to Apple Root CA DER file |
| `APP_ATTEST_RP_ID` | No | Expected RP ID (default: `TEAMID.com.obsidion.wallet`) |
| `APP_ATTEST_ENV` | No | `production` or `development` (controls AAGUID validation) |
| `PORT` | No | Server port (default: `5020`) |

When `APP_ATTEST_SIGNING_KEY` is set, the backend starts with App Attest routes enabled at `/fees/api/app-attest/`.

### AAGUID Values

| Environment | AAGUID (16 bytes, UTF-8) |
|-------------|--------------------------|
| Development | `appattestdevelop` |
| Production | `appattest\0\0\0\0\0\0\0` |

### Deployment Steps

1. **Deploy EnrollmentPortal** to L1 with the backend as admin
2. **Compile Noir contracts**: `cd contracts/fee_paying/app_attest_fpc && nargo compile`
3. **Deploy AppAttestFPC** to Aztec with the backend's Schnorr public key
4. **Fund the FPC** with fee juice via L1->L2 bridge
5. **Start the backend** with `APP_ATTEST_SIGNING_KEY` set

---

## File Map

### Core System

| File | Layer | Role |
|------|-------|------|
| `l1-bridge/contracts/EnrollmentPortal.sol` | L1 | Enrollment registry: P256 pubkeys + tpkMHash |
| `l1-bridge/test/EnrollmentPortal.t.sol` | L1 | Foundry tests for enrollment/revocation |
| `aztec-contracts/contracts/fee_paying/app_attest_fpc/src/main.nr` | L2 | FPC contract: verify, nullify, pay fees |
| `aztec-contracts/contracts/libs/app_attest_lib/src/lib.nr` | L2 | Noir library: Poseidon2 hash + Schnorr verify |
| `aztec-contracts/contracts/libs/app_attest_lib/src/tests/` | L2 | Noir unit tests with auto-generated fixtures |
| `aztec-contracts/src/artifacts/AppAttestFPC.ts` | Client | Auto-generated TypeScript contract wrapper |
| `aztec-contracts/src/feePaymentMethod/app_attest_fee_payment_method.ts` | Client | FeePaymentMethod for tx submission |

### Backend Services

| File | Role |
|------|------|
| `backend/fees/src/appAttest/appAttestService.ts` | Orchestrator: P256 verify, rate limit, Schnorr sign |
| `backend/fees/src/appAttest/approvalSigner.ts` | Schnorr signing with Poseidon2 hash |
| `backend/fees/src/appAttest/appleAttestVerifier.ts` | Apple App Attest CBOR + cert chain verification |
| `backend/fees/src/appAttest/enrollmentPortalClient.ts` | Viem client for reading L1 enrollments |
| `backend/fees/src/appAttest/rateLimiter.ts` | In-memory 20 tx/day rate limiter |
| `backend/fees/src/appAttest/types.ts` | TypeScript interfaces for all data types |
| `backend/fees/src/appAttest/index.ts` | Barrel exports |
| `backend/fees/src/routes/appAttest.ts` | Express router: `/attest` and `/approve` |
| `backend/fees/app.ts` | Express server entry point |
| `backend/shared/crypto/certChain.ts` | X.509 certificate chain verification utilities |

### Test & Fixture Generation

| File | Role |
|------|------|
| `backend/fees/test/appAttest/appAttestFPC.integration.test.ts` | Full E2E integration test (L1 + L2 + backend) |
| `backend/fees/test/appAttest/appAttestService.test.ts` | Unit tests for service orchestrator |
| `backend/fees/test/appAttest/approvalSigner.test.ts` | Unit tests for Schnorr signing |
| `backend/fees/test/appAttest/rateLimiter.test.ts` | Unit tests for rate limiter |
| `backend/fees/test/appAttest/appleAttestVerifier.test.ts` | Unit tests for Apple attestation |
| `backend/fees/scripts/generateTestCertChain.ts` | Generates Apple attestation test fixtures |
| `aztec-contracts/scripts/generate-app-attest-fixtures.mjs` | Generates Schnorr signature test fixtures |
| `aztec-contracts/scripts/sync-app-attest-to-noir.mjs` | Syncs JSON fixtures to Noir test helpers |
