---
title: Fee Payer Contract
---
# ObsidionFPC ZK Sponsor Specification

> Technical specification for the two ZK-sponsored fee payment flows in the
> Obsidion wallet: `fee_entrypoint_sponsor_zk` (account-entrypoint model) and
> `sponsor_call_zk` (FPC-as-entrypoint model).

## 1. Overview

The ObsidionFPC contract pays transaction fees on behalf of users who prove
they hold a genuine Apple device. Instead of requiring users to hold fee tokens,
the FPC absorbs the fee after verifying a recursive ZK proof of the device's
App Attest certificate chain and a per-transaction Schnorr signature from a
derived Grumpkin key.

Two entrypoints serve different call patterns:


| Entrypoint                  | Who sits at the top of the call stack | Use case                                                                                                          |
| --------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `fee_entrypoint_sponsor_zk` | **User's account contract**           | User submits a normal transaction through their account entrypoint; the FPC is attached as the fee payment method |
| `sponsor_call_zk`           | **The FPC itself**                    | The FPC dispatches the user's function call directly — no account entrypoint is involved                          |


Both share the same cryptographic verification pipeline. The difference is the
call stack topology and who originates the sponsored function call.

### 1.1 Purpose: rate limiting, not access control

Sponsorship exists to give genuine users a reasonable number of free
transactions without letting the FPC be drained. App Attest (and, on other
platforms, Play Integrity) gives a strong guarantee that a request comes from a
genuine, non-jailbroken app instance; the per-day nullifier limit
(`MAX_DAILY_TX`) bounds how much any one device can spend. It is a rate-limiting
mechanism, not an identity or authorization system.

When a user exhausts their daily sponsored quota, the wallet falls back to
paying fees in USDC. The previous **quote FPC** fallback (adapted from
Nethermind's `aztec-fpc`) is **deprecated**: it had no App Attest gate and, per
the Oxide design, a user could simply withhold the fee tokens with no way for
the FPC to collect — i.e. it is rugable. It has been removed.

### 1.2 Platform support

| Platform   | Status      | Attestation    | Notes                                                                                                                                                                            |
| ---------- | ----------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apple iOS  | **Shipped** | App Attest     | Single fixed cert chain (1 root, 1 intermediate, credential). This spec describes this flow.                                                                                    |
| Android    | Implemented (unverified on hardware) | Play Integrity + Key Attestation | Keystore attestation chain proven in-circuit (`app_attest_chain_android`); the Play Integrity token is verified server-side by the fees service (§2.7). The credential key signs `client_data` with a separate P-256 sig the circuit verifies. Needs Play Console keys + a real device to verify end-to-end. |
| GrapheneOS | Future      | TBD            | Open question.                                                                                                                                                                  |

Both platforms feed the same sponsorship entrypoints: the enrollment proof
always exposes the same 4 public outputs, and a platform is enabled on-chain by
trusting its circuit vkey hash (`trust_vkey`) and its attestation-root hash
(`trust_root_ca`). Only a fixed Android chain shape is supported so far (§2.7);
the per-device circuit-builder for arbitrary chain shapes remains future work.

> **Backend services** (as opposed to end-user devices) use a separate
> **password-gated FPC** (`packages/contracts/contracts/fee_paying/password_fpc`),
> not the App Attest ZK flow described here.

## 2. Shared Cryptographic Infrastructure

### 2.1 Apple App Attest Certificate Chain Proof

A recursive UltraHonk proof that verifies the Apple attestation certificate
chain binding a Grumpkin public key and the user's tagging public key to a
genuine Apple device.

**Circuit**: `packages/contracts/circuits/app_attest_chain/`

**Public outputs** (4 Fields):

```
[grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash]
```

- `grumpkin_pk_x`, `grumpkin_pk_y` — The Grumpkin public key embedded in
`client_data` during device enrollment
- `root_ca_hash` — Hash of the Apple root CA public key coordinates
- `tpk_m_hash` — `Poseidon2::hash([tpk_m.x, tpk_m.y], 2)` of the user's
master tagging public key, also embedded in `client_data`

**Proof size**: 500 Fields. **Verification key size**: 115 Fields.

The proof is generated once per device enrollment and cached. It does not
change between transactions — only the per-tx Schnorr signature varies.

### 2.2 Grumpkin Key Derivation

During enrollment, a random Grumpkin private key is generated on-device. The
corresponding public key is embedded in the App Attest `client_data` alongside
the user's `tpk_m` (master tagging public key). The attestation binds these
values to the device hardware.

The Grumpkin private key is stored in secure device storage and used to produce
per-transaction Schnorr signatures.

### 2.3 Approval Hash and Schnorr Signature

Each transaction requires a fresh Schnorr signature over an approval hash:

```
approval_hash = poseidon2_hash_with_separator(
    [date, tx_index, tpk_m_hash],
    domain_separator
)
```

- `date` — Packed YYYYMMDD integer (e.g. `20260508`) matching the anchor
block's UTC date
- `tx_index` — 0-based index within the daily window (max `MAX_DAILY_TX - 1`)
- `tpk_m_hash` — From the cert chain proof public outputs
- `domain_separator` — Function-specific; see each flow below

The Schnorr signature is verified against the Grumpkin public key from the
cert chain proof.

**Important**: `poseidon2_hash_with_separator` uses `IV = separator` directly.
This corresponds to `@aztec/foundation/crypto/poseidon`'s
`poseidon2HashWithSeparator()` on the TS side. The `tpk_m_hash` itself uses
Noir's `Poseidon2::hash([x, y], 2)` which has `IV = N * 2^64` — this matches
`@zkpassport/poseidon2`'s `poseidon2Hash()`. These are two different hash
functions with different IV conventions.

### 2.4 Date Freshness and Expiration

```noir
assert_fresh_app_attest_approval(context, date)
```

1. Reads the anchor block timestamp
2. Asserts `date == pack_date(anchor_date)` — the packed YYYYMMDD must match
  the anchor block's UTC date
3. Sets transaction expiration to `min(anchor_ts + 3600s, end_of_anchor_day)`

This ensures the approval is valid only for the current UTC day and expires
within at most 1 hour.

### 2.5 Replay Protection

Each transaction pushes a nullifier:

```
nullifier = poseidon2_hash_with_separator(
    [date, tx_index, tpk_m_hash],
    domain_separator
)
```

The `(date, tx_index, tpk_m_hash)` triple is unique per transaction. With
`MAX_DAILY_TX = 1000` and per-day scoping, a user can submit at most 1000
sponsored transactions per UTC day. (This limit was raised from 20 to 1000 in
PR #300; changing it alters the `obsidion_fpc` contract class, so a redeploy is
required — see deployment notes.)

### 2.6 Fee Cap Enforcement

Both flows enforce `assert_fee_within_max` in private before any execution:

```noir
let total_gas = gas_settings.gas_limits + gas_settings.teardown_gas_limits;
let max_possible_fee = (total_gas.da_gas as u128) * max_fees_per_gas.fee_per_da_gas
    + (total_gas.l2_gas as u128) * max_fees_per_gas.fee_per_l2_gas;
assert(max_possible_fee <= max_fee);
```

This prevents a transaction's private execution from being provable if it could
exceed the FPC's configured `max_fee`. Without this check, an over-budget
transaction could be proven, included in a block, and the FPC would be forced
to pay more than `max_fee`.

### 2.7 Android: Key Attestation Proof + Server-Verified Play Integrity

The Android enrollment proof (`packages/contracts/circuits/app_attest_chain_android/`)
plays the role §2.1's Apple proof plays, with the same 4 public outputs and the
same client_data v2 layout. Differences:

- **Chain**: Google Hardware Attestation Root (RSA-4096, e=65537) → one ECDSA
  P-256 intermediate → AndroidKeyStore credential cert (P-256). Each pubkey is
  pinned inside its chain-signed TBS. This is the only chain shape supported
  so far; 2–3-intermediate chains and the Feb-2026 ECDSA P-384 root need their
  own circuit variants. The circuit also asserts the attestation extension's
  key origin is GENERATED (TEE/StrongBox-created, never imported).
  `root_ca_hash` is Poseidon2 over the root RSA modulus packed into 17
  31-byte-chunk Fields (vs Apple's 4-Field packed P-384 coordinates — the
  preimage lengths differ, so the two platforms' trusted roots can never
  collide in `trusted_roots`).
- **client_data binding**: Android Keystore key attestation has no Apple-style
  nonce path from client data into the credential cert. Instead the hardware
  key signs the 32-byte Poseidon2-packed `client_data` hash (`SHA256withECDSA`),
  and the circuit verifies that P-256 signature against the credential cert's
  public key, plus asserts the attestation extension's
  `attestationApplicationId` is the Obsidion package.
- **Play Integrity is NOT in-circuit.** Enrollment posts the encrypted token,
  cert chain, `clientDataHash`, and hardware signature to the fees service
  (`POST /attestation/android/verify-token`,
  `packages/backend/fees/src/attestation/`). The server decrypts the token
  locally (AES-KW + AES-GCM with the Play Console keys), verifies Google's
  ES256 signature, enforces `PLAY_RECOGNIZED` +
  `MEETS_DEVICE_INTEGRITY`/`MEETS_STRONG_INTEGRITY` + package name, checks the
  nonce binding `base64url(SHA256(clientDataHash ‖ signature))`, pins the chain
  to the published Google roots, and rejects chains containing certificates on
  Google's attestation revocation list
  (`https://android.googleapis.com/attestation/status`). This is an enrollment
  gate only: the server can refuse Android enrollment but contributes nothing
  to on-chain trust, which rests entirely on the ZK proof.
- **Device side**: Kotlin `AppAttestModule`
  (`modules/native-ui/android/.../bridge/`), same JS interface as iOS. Env:
  `PLAY_INTEGRITY_ENCRYPTION_KEY`, `PLAY_INTEGRITY_SIGNING_KEY`,
  `ANDROID_PACKAGE_NAME`, `PLAY_INTEGRITY_ALLOW_DEV`, `SKIP_REVOCATION_CHECK`
  (fees service); the app manifest needs the Play Console
  `cloud_project_number`.

## 3. Flow 1: `fee_entrypoint_sponsor_zk`

### 3.1 Call Stack Topology

```
User Account Entrypoint (top of stack)
  └─ ... user's function calls ...
FPC.fee_entrypoint_sponsor_zk (fee payment method, setup phase)
  └─ verifies cert chain + signature
  └─ pushes nullifier
  └─ sets FPC as fee payer
  └─ ends setup phase
```

The user's account contract sits at the top of the call stack and executes
the user's function calls through its normal entrypoint. The FPC's
`fee_entrypoint_sponsor_zk` runs as the fee payment method in the setup
phase — it does not dispatch any user calls.

### 3.2 Contract Function Signature

```noir
fn fee_entrypoint_sponsor_zk(
    cert_chain_vkey: [Field; 115],   // Verification key for cert chain circuit
    cert_chain_proof: [Field; 500],  // Recursive proof
    grumpkin_pk_x: Field,            // From proof public outputs
    grumpkin_pk_y: Field,
    root_ca_hash: Field,             // From proof public outputs
    tpk_m_hash: Field,               // From proof public outputs
    signature: [u8; 64],             // Per-tx Schnorr signature
    date: u64,                       // YYYYMMDD packed integer
    tx_index: u16,                   // 0-based daily index
)
```

### 3.3 Domain Separator

Computed at compile time from the function's type signature:

```noir
let sponsor_zk_selector = comptime {
    FunctionSelector::from_signature(
        "fee_entrypoint_sponsor_zk([Field;115],[Field;500],Field,Field,Field,Field,[u8;64],u64,u16)",
    ).to_field()
};
```

The value is used for:

- The `domain_sep` in `verify_app_attest_approval()`
- The `domain_sep` in the nullifier hash

### 3.4 Verification Steps (in order)

1. `assert_fee_within_max` — Gas settings within FPC's max_fee
2. `get_public_keys(msg_sender())` → compute `tpk_m_hash` → assert matches input
3. Hash vkey → assert delayed-current `trusted_vkeys[vkey_hash] == true`
4. Assert delayed-current `trusted_roots[root_ca_hash] == true`
5. `verify_proof_with_type(vkey, proof, [pk_x, pk_y, root_ca_hash, tpk_m_hash], vkey_hash, HONK)`
6. Assert Grumpkin pubkey on curve: `y^2 == x^3 - 17`
7. `assert_fresh_app_attest_approval(context, date)`
8. `verify_app_attest_approval(derived_pubkey, signature, date, tx_index, tpk_m_hash, sponsor_zk_selector)`
9. Push nullifier and set FPC as fee payer
10. `end_setup()`

### 3.5 SDK: `ZKAppAttestFeePaymentMethod`

**File**: `packages/sdk/src/feePaymentMethod/zk_app_attest_fee_payment_method.ts`

Implements the `FeePaymentMethod` interface. Constructs an `ExecutionPayload`
with a single `FunctionCall` to `fee_entrypoint_sponsor_zk`.

The dispatch selector uses the same signature string as the contract:

```typescript
FunctionSelector.fromSignature(
  "fee_entrypoint_sponsor_zk([Field;115],[Field;500],Field,Field,Field,Field,[u8;64],u64,u16)"
)
```

### 3.6 When to Use

- Standard user transactions where the user has a deployed account contract
- The user's account entrypoint handles call execution and authwit
- Fee sponsorship is transparent — the user's tx looks normal, only the fee
payment method changes

## 4. Flow 2: `sponsor_call_zk`

### 4.1 Call Stack Topology

```
FPC.sponsor_call_zk (top of stack, NO msg_sender)
  ├─ verifies cert chain + signature (setup phase)
  ├─ pushes nullifier
  ├─ sets FPC as fee payer
  ├─ ends setup phase
  └─ FPC._call_sponsored_fn(call)  (revertible phase)
       └─ target_contract.function(args)
            └─ (if authwit needed) user_account.verify_private_authwit()
```

The FPC sits at the top of the call stack. There is no account entrypoint.
The FPC dispatches the user's function call through `_call_sponsored_fn`
after completing verification.

**Key difference**: `msg_sender` is `None` at the top of the stack (enforced
by the contract). The sponsored function sees `msg_sender == FPC address`.

### 4.2 Contract Function Signature

```noir
fn sponsor_call_zk(
    call: FunctionCall,              // The function to dispatch
    user: AztecAddress,              // User whose tpk_m is bound in the proof
    cert_chain_vkey: [Field; 115],
    cert_chain_proof: [Field; 500],
    grumpkin_pk_x: Field,
    grumpkin_pk_y: Field,
    root_ca_hash: Field,
    tpk_m_hash: Field,
    signature: [u8; 64],
    date: u64,
    tx_index: u16,
)
```

The `FunctionCall` struct contains:

```noir
struct FunctionCall {
    args_hash: Field,
    function_selector: FunctionSelector,
    hide_msg_sender: bool,
    is_static: bool,
    target_address: AztecAddress,
    is_public: bool,
}
```

### 4.3 Domain Separator

Uses `self.context.selector().inner` — the runtime dispatch selector of
`sponsor_call_zk` itself. Unlike `fee_entrypoint_sponsor_zk` which uses a
comptime constant, this reads the selector dynamically.

### 4.4 Verification Steps (in order)

1. Assert `max_fees > 0` → enforce setup phase (not in revertible phase)
2. `assert_fee_within_max` — Gas settings within FPC's max_fee
3. Assert `msg_sender == None` (must be top of stack)
4. `get_public_keys(user)` → compute `tpk_m_hash` → assert matches input
5. Hash vkey → assert delayed-current `trusted_vkeys[vkey_hash] == true`
6. Assert delayed-current `trusted_roots[root_ca_hash] == true`
7. `verify_proof_with_type(vkey, proof, [pk_x, pk_y, root_ca_hash, tpk_m_hash], vkey_hash, HONK)`
8. Assert Grumpkin pubkey on curve: `y^2 == x^3 - 17`
9. `assert_fresh_app_attest_approval(context, date)`
10. `verify_app_attest_approval(derived_pubkey, signature, date, tx_index, tpk_m_hash, selector)`
11. Push nullifier and set FPC as fee payer
12. Conditionally `end_setup()`
13. `set_sender_for_tags(user)` — unconstrained oracle for note tagging
14. `_call_sponsored_fn(call)` — dispatch the user's function

### 4.5 Function Dispatch (`_call_sponsored_fn`)

```noir
fn _call_sponsored_fn(call: FunctionCall) {
    if call.is_public {
        context.call_public_function_with_calldata_hash(...)
    } else {
        context.call_private_function_with_args_hash(...)
    }
}
```

Private calls use `call_private_function_with_args_hash` — the oracle
reconstructs full args from the hash. Public calls use
`call_public_function_with_calldata_hash`. `hide_msg_sender` is only
allowed for public calls.

### 4.6 Authwit in the `sponsor_call_zk` Flow

When the sponsored function triggers an authwit check (e.g., a token
`transfer_private_to_private` checks if the caller is authorized), the
authwit consumer is the target contract (e.g., the token contract), and the
`msg_sender` seen by the target is the FPC address.

The SDK creates an authwit that authorizes the FPC to call the sponsored
function on behalf of the user:

```typescript
const sponsoredAuthwit = await wallet.createAuthWit(userAddress, {
  caller: fpcAddress,
  call: sponsoredCall,
})
```

For accounts using inline signature verification (e.g., ECDSA K256 alpha
accounts), `verify_private_authwit` loads an ECDSA witness and verifies the
signature directly — no `IntentsHashNote` is needed.

### 4.7 SDK: `sendObsidionSponsoredCallZk`

**File**: `packages/sdk/src/feePaymentMethod/obsidion-fpc-helpers.ts`

Orchestrates the full `sponsor_call_zk` transaction:

1. `buildNoirFunctionCall(sponsoredCall)` — Converts the TS `FunctionCall`
  to the Noir struct shape (hashes args, extracts selector, etc.)
2. Creates authwit: `wallet.createAuthWit(userAddress, { caller: fpcAddress, call: sponsoredCall })`
3. Builds `GasSettings` from calibrated limits + overhead + current min fees
4. Calls `fpcContract.methods.sponsor_call_zk(noirCall, user, vkey, proof, ...)`
5. Wraps payload with `feePayer = fpcAddress`
6. Sends via `wallet.sendTx(payload, { from: undefined, additionalScopes: [userAddress, fpcAddress] })`

`from: undefined` signals the transaction has no account entrypoint (top-of-stack).

### 4.8 Future: Call Restriction for `sponsor_call_zk`

Currently `sponsor_call_zk` dispatches any `FunctionCall` the user provides —
there is no on-chain restriction on which contracts or functions the FPC will
sponsor. This means a user with a valid App Attest proof could ask the FPC to
pay for calls to arbitrary contracts, not just Obsidion's own.

Several approaches could restrict sponsored calls to Obsidion contracts and
functions. These are future options — none are implemented yet.

#### Option A: Allowed-Calls Merkle Tree

An operator-managed Merkle tree of allowed calls. Each leaf is a hash of
`(target_address, function_selector)` (or just `target_address` for
contract-level gating). The tree root is stored on-chain as a
`PublicImmutable<Field>`.

At dispatch time, `sponsor_call_zk` would:

1. Accept an additional `allowed_call_proof: [Field; TREE_DEPTH]` parameter
  (the Merkle sibling path)
2. Compute the leaf: `leaf = poseidon2_hash([call.target_address, call.function_selector])`
3. Walk the sibling path up to the stored root
4. Assert the computed root matches the on-chain root

```
sponsor_call_zk(call, user, ..., allowed_call_proof)
  ├─ leaf = hash(call.target_address, call.function_selector)
  ├─ assert merkle_verify(leaf, allowed_call_proof, stored_root)
  ├─ ... existing verification ...
  └─ _call_sponsored_fn(call)
```

**Admin operations**:


| Function                       | Purpose                                |
| ------------------------------ | -------------------------------------- |
| `set_allowed_calls_root(root)` | Update the Merkle root (operator-only) |


The operator builds the tree off-chain from the set of approved
`(contract, selector)` pairs, publishes the root on-chain, and distributes
the sibling paths to clients (e.g., via the backend fees service or bundled
in the app). Adding or removing an allowed call requires recomputing the
tree and updating the root.

**Granularity options**:

- **Contract + selector**: Only specific functions on specific contracts are
sponsorable. Tightest control, but requires a tree update for each new
function.
- **Contract only**: Any function on an approved contract is sponsorable.
Simpler to manage, but permits calls to functions the operator may not
have intended to sponsor.
- **Hybrid**: Leaf = `hash(target_address, selector_or_zero)`. A zero
selector acts as a wildcard for that contract. The verification logic
first checks the exact `(address, selector)` leaf; if absent, checks
`(address, 0)`.

**Why a Merkle tree instead of a storage map**: The check runs in private
context. A storage map would require one `PublicImmutable` read per allowed
entry (each needing a historical storage proof). A single Merkle root read
plus an in-circuit path verification is cheaper and scales to hundreds of
allowed calls without additional storage slots.

**SDK impact**: `sendObsidionSponsoredCallZk` would need the sibling path
as an additional parameter. The backend fees service (or a static config)
would serve the current tree and paths for each supported call.

**Best suited for**: Contracts with known, stable addresses (e.g., the
ObsidionToken, FPC itself, identity registry).

#### Option B: Trusted Contract Class IDs with Address Recomputation

Some Obsidion contracts — paylink contracts in particular — don't have
constant addresses. Each paylink is a fresh deployment with a unique address
derived from its constructor arguments and salt. An address-based allowlist
can't cover these because the address isn't known until deployment time.

Instead, the FPC can enforce the contract's **class ID** — the hash of the
contract's bytecode and artifact. All instances of the same contract share
the same class ID regardless of their deployment address.

The verification would:

1. Store a set of trusted class IDs on-chain (operator-managed)
2. At dispatch time, accept the class ID and the deployment parameters
  (salt, constructor args, deployer, etc.) as additional inputs
3. Recompute the expected contract address from the class ID and deployment
  parameters using Aztec's address derivation:
4. Assert the recomputed address matches `call.target_address`
5. Assert the class ID is in the trusted set

```
sponsor_call_zk(call, user, ..., class_id, salt, init_hash, deployer)
  ├─ assert trusted_class_ids[class_id] == true
  ├─ expected_addr = compute_address(class_id, salt, init_hash, deployer)
  ├─ assert expected_addr == call.target_address
  ├─ ... existing verification ...
  └─ _call_sponsored_fn(call)
```

**Admin operations**:


| Function                    | Purpose                                         |
| --------------------------- | ----------------------------------------------- |
| `trust_class_id(class_id)`  | Add a contract class ID to the trusted set      |
| `revoke_class_id(class_id)` | Remove a contract class ID from the trusted set |


**Advantages over the Merkle tree approach**:

- Covers contracts with unpredictable addresses (paylinks, per-user
contract instances)
- No tree recomputation when new instances are deployed — the class ID
stays the same
- Proves the target is genuinely an instance of the trusted contract, not
just an address that happens to be on a list

**Tradeoffs**:

- Requires the caller to provide deployment parameters (salt, init hash,
deployer) so the address can be recomputed in-circuit
- The address derivation formula must match Aztec's — any protocol changes
to address computation would require a contract update
- Trusting by class ID means all functions on that contract class are
sponsorable (no per-selector gating unless combined with Option A)

**Best suited for**: Paylink contracts, per-user contract instances, and
any contract class where new deployments happen frequently.

#### Option C: Hybrid

Combine both approaches. Use a Merkle tree for fixed-address contracts
(token, identity registry) and class ID verification for dynamic-address
contracts (paylinks). The FPC could accept a mode flag or use separate
entrypoints to determine which check to apply.

---

All call restriction options apply only to `sponsor_call_zk`. The
`fee_entrypoint_sponsor_zk` flow does not need them because the FPC does
not dispatch calls — the user's account entrypoint does, and the FPC only
pays the fee.

### 4.9 When to Use

- When the user's account contract doesn't support the traditional fee
payment method attachment (e.g., certain account types)
- When you want the FPC to fully control the call dispatch
- For "gasless" UX where the user never interacts with fee concepts
- When the user's account entrypoint isn't needed (single function calls)

## 5. Gas Calibration System

### 5.1 The `calibrate` Entrypoint

```noir
fn calibrate(call: FunctionCall, user: AztecAddress)
```

An admin-gated, simulation-only entrypoint that dispatches the sponsored
function through the same `_call_sponsored_fn` path as `sponsor_call_zk`,
but without any ZK verification, nullifier push, or fee payer setup. This
measures the sponsored function's standalone gas.

**Auth**: Uses an inner-hash authwit verified against the operator's account
(the FPC's configured admin). Because `msg_sender` is `None` at top of
stack, it uses `compute_inner_authwit_hash` + `static_call_private_function`
to the operator's `verify_private_authwit`.

### 5.2 Gas Computation Formula

```
totalGas = calibrate.gas + FPC_SPONSOR_ZK_OVERHEAD
```

The overhead constants are pinned in
`packages/sdk/src/feePaymentMethod/fpc-gas-constants.ts` and validated by
`packages/sdk/test/fpc/fpcOverhead.test.ts`, which compares `sponsor_call_zk`
simulation against `calibrate` simulation on a real deployment.

Overhead splits by pricing regime:

- **Private-only** sponsored function: `FPC_SPONSOR_ZK_OVERHEAD_*_PRIVATE`
- **Public-enqueuing** sponsored function: `FPC_SPONSOR_ZK_OVERHEAD_*_PUBLIC`

### 5.3 SDK: `calibrateObsidionFPC`

**File**: `packages/sdk/src/feePaymentMethod/obsidion-fpc-helpers.ts`

1. Converts the sample call to Noir shape
2. Creates authwits (operator calibrate authwit + user sponsored authwit)
3. Builds a `TxExecutionRequest` via `DefaultEntrypoint`
4. Simulates via `pxe.simulateTx` with `skipFeeEnforcement: true`
5. Returns `{ daGas, l2Gas, hasPublicCall }`

## 6. Mobile Integration

### 6.1 Enrollment (Once Per Device)

**File**: `packages/mobile/wallet-mobile/src/platform/fees/SponsorZkService.ts`

Triggered after account creation. Runs in the background:

1. `AppAttestService.enroll()`:
  a. Generate random Grumpkin keypair
   b. Build `client_data` embedding Grumpkin pubkey + user's `tpk_m`
   c. Hash `client_data` with Poseidon2 (matching circuit's nonce computation)
   d. Call `AppAttest.attestKey(keyId, clientDataHash)` — iOS hardware attestation
   e. Parse Apple attestation response
   f. Build circuit inputs from attestation
   g. Generate UltraHonk proof via native Rust prover (ACVM + bb-rn.js)
2. Cache proof bundle (vkey fields + proof fields + public inputs) in device storage
3. Store Grumpkin private key in secure storage

### 6.2 Per-Transaction

```
SponsorZkService.createFeePaymentMethod()
  1. Load cached proof + Grumpkin private key
  2. Get and increment daily tx index (resets each UTC day)
  3. Compute approval_hash = poseidon2_hash_with_separator(
       [date, tx_index, tpk_m_hash],
       sponsor_zk_selector
     )
  4. Schnorr-sign approval_hash with Grumpkin private key
  5. Return ZKAppAttestFeePaymentMethod instance
```

### 6.3 Daily Transaction Limit

Enforced both on-device (client-side check in `getAndIncrementTxIndex`) and
on-chain (`assert(tx_index < MAX_DAILY_TX)` where `MAX_DAILY_TX = 1000`,
defined in `packages/contracts/contracts/libs/fpc/src/lib.nr`).
The on-device counter resets when the UTC date changes.

### 6.4 Recovery and Versioning

On app startup, `checkAndRecoverEnrollment()`:

- Detects interrupted enrollments (state stuck at "enrolling") and resets
- Detects stale proofs (cached vkey hash doesn't match current circuit's
`EXPECTED_APP_ATTEST_VKEY_HASH`) and clears for re-enrollment
- Detects `tpk_m_hash` mismatches when loading cached proofs

## 7. On-Chain Trust Configuration

### 7.1 Storage

```noir
config: PublicImmutable<Config>           // operator address + Grumpkin pubkey
trusted_roots: Map<Field, DelayedPublicMutable<bool, 3600>> // root CA trust flags
trusted_vkeys: Map<Field, DelayedPublicMutable<bool, 3600>> // verification key trust flags
max_fee: DelayedPublicMutable<u128, 3600>  // maximum fee the FPC will pay per tx
```

The constructor accepts the initial root CA hash and verification-key hash,
and bootstraps those trust flags plus `max_fee` as current immediately. Later
admin updates are delayed by one hour before becoming current for private
reads. Private reads also constrain the transaction expiration timestamp to
the delayed-mutable read horizon.

### 7.2 Admin Functions (operator-only)


| Function                                        | Purpose                                         |
| ----------------------------------------------- | ----------------------------------------------- |
| `set_root_ca_trusted(hash, trusted)`            | Schedule a root CA trust flag update            |
| `trust_root_ca(hash)` / `untrust_root_ca(hash)` | Convenience wrappers for root trust             |
| `set_vkey_trusted(hash, trusted)`               | Schedule a verification-key trust flag update   |
| `trust_vkey(hash)` / `untrust_vkey(hash)`       | Convenience wrappers for verification-key trust |
| `set_max_fee(max_fee)`                          | Schedule a max-fee update                       |


Vkey hash: `Poseidon2::hash(cert_chain_vkey, 115)` (separator = vkey length).

Root and vkey trust are reversible flags. There is no separate permanent
revocation map: untrusting a root or vkey schedules the flag to become `false`
after the one-hour delay, and trusting it again schedules the flag back to
`true`.

## 8. Comparison of the Two ZK Flows


| Aspect                       | `fee_entrypoint_sponsor_zk`                 | `sponsor_call_zk`                                         |
| ---------------------------- | ------------------------------------------- | --------------------------------------------------------- |
| Top of stack                 | User's account contract                     | FPC contract                                              |
| `msg_sender` at FPC          | User's account address                      | `None`                                                    |
| Who dispatches user calls    | User's account entrypoint                   | FPC via `_call_sponsored_fn`                              |
| Domain separator             | Comptime constant `0xfb14f99a`              | Runtime `self.context.selector()`                         |
| Setup phase enforcement      | Implicit (fee entrypoint)                   | Explicit conditional check                                |
| Note tagging                 | Handled by account entrypoint               | FPC calls `set_sender_for_tags(user)`                     |
| Authwit model                | Normal (account entrypoint created intents) | Inline verification (FPC is `msg_sender` for child calls) |
| Accepts `FunctionCall` param | No                                          | Yes                                                       |
| SDK class                    | `ZKAppAttestFeePaymentMethod`               | `sendObsidionSponsoredCallZk()` helper                    |
| Gas calibration              | Not needed (standard fee estimation)        | `calibrateObsidionFPC()` + overhead constants             |


## 9. Key File Reference


| File                                                                         | Purpose                                                                        |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `packages/contracts/contracts/fee_paying/obsidion_fpc/src/main.nr`           | FPC contract (both entrypoints)                                                |
| `packages/contracts/contracts/libs/fpc/src/lib.nr`                           | Shared verification: date freshness, approval hash                             |
| `packages/sdk/src/feePaymentMethod/zk_app_attest_fee_payment_method.ts`      | `ZKAppAttestFeePaymentMethod` class                                            |
| `packages/sdk/src/feePaymentMethod/obsidion-fpc-helpers.ts`                  | `calibrateObsidionFPC`, `sendObsidionSponsoredCallZk`, `buildNoirFunctionCall` |
| `packages/sdk/src/feePaymentMethod/fpc-gas-constants.ts`                     | Gas overhead constants                                                         |
| `packages/mobile/wallet-mobile/src/platform/fees/SponsorZkService.ts`        | Mobile enrollment orchestration + payment method creation                      |
| `packages/mobile/wallet-mobile/src/platform/appAttest/AppAttestService.ts`   | Device enrollment, Schnorr signing, proof validation                           |
| `packages/mobile/wallet-mobile/src/platform/appAttest/appAttestConstants.ts` | Apple root CA keys, client_data layout, selector signature                     |
| `packages/contracts/circuits/app_attest_chain/`                              | Noir cert chain circuit                                                        |
| `packages/backend/fees/test/ObsidionFPC/sponsorZk.integration.test.ts`       | Integration tests for `fee_entrypoint_sponsor_zk`                              |
| `packages/backend/fees/test/ObsidionFPC/sponsorCallZk.integration.test.ts`   | Integration tests for `sponsor_call_zk`                                        |
| `packages/sdk/test/fpc/fpcOverhead.test.ts`                                  | Gas overhead measurement tests                                                 |


