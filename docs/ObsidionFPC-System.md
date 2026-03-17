// TODOS:

- Contract that stores our pubkeys to read / hardcode them in the contract?

# ObsidionFPC Fee System

The ObsidionFPC system enables Aztec transactions to be paid for by a Fee Paying Contract (FPC),
removing the need for users to hold fee juice directly. It supports two flows:

- **Sponsor flow** — Free transactions for enrolled users, authenticated via Apple App Attest (P256
  signatures) and rate-limited to 20/day.
- **Quote flow** — User pays in a token (e.g. USDC) at an exchange rate set by the operator; used as
  a fallback when sponsor limits are exhausted or when sponsor credentials are not provided.

Both flows share a single on-chain contract (`ObsidionFPC`) and a unified backend endpoint.

---

## Architecture

```
┌─────────┐         POST /fees/api/fpc/fee          ┌─────────────┐
│  Client  │ ──────────────────────────────────────▶ │   Backend   │
│  (App)   │ ◀────────────────────────────────────── │  (Express)  │
└────┬─────┘       { flow, signature, ... }          └──────┬──────┘
     │                                                      │
     │  builds FeePaymentMethod                             │  L1 read: enrollment lookup
     │  sends tx to Aztec                                   │  Rate limit check (in-memory)
     │                                                      │  Schnorr sign (Grumpkin)
     ▼                                                      ▼
┌──────────────────────────────────────────────────────────────────┐
│                    Aztec L2 — ObsidionFPC Contract              │
│                                                                  │
│  fee_entrypoint_sponsor(...)   fee_entrypoint_quote(...)        │
│    ▸ derives tpkMHash            ▸ verifies Schnorr quote sig   │
│    ▸ verifies Schnorr sig        ▸ transfers tokens to operator │
│    ▸ pushes nullifier            ▸ pushes nullifier             │
│    ▸ sets FPC as fee payer       ▸ sets FPC as fee payer        │
└──────────────────────────────────────────────────────────────────┘
                          │
                          │ (enrollment data)
                          ▼
              ┌──────────────────────┐
              │   L1 — Ethereum      │
              │  EnrollmentPortal.sol │
              │  (P256 pubkeys,      │
              │   tpkMHash, expiry)  │
              └──────────────────────┘
```

---

## Sponsor Flow (App Attest)

The sponsor flow allows enrolled users to transact for free (the FPC pays gas). It is rate-limited
to **20 transactions per 24-hour rolling window** per user.

### 1. L1 Enrollment

Users are enrolled on L1 via `EnrollmentPortal.sol`. An admin calls
`enrollUser(userIdHash, p256PubkeyX, p256PubkeyY, tpkMHash, attestationData)` which stores:

| Field         | Type      | Description                                        |
| ------------- | --------- | -------------------------------------------------- |
| `active`      | `bool`    | Whether enrollment is currently valid              |
| `enrolledAt`  | `uint64`  | Block timestamp of enrollment                      |
| `expiresAt`   | `uint64`  | Expiry timestamp (0 = no expiry in v1)             |
| `p256PubkeyX` | `bytes32` | X coordinate of the user's P256 public key         |
| `p256PubkeyY` | `bytes32` | Y coordinate of the user's P256 public key         |
| `tpkMHash`    | `bytes32` | Hash of the user's Aztec master tagging public key |

### 2. Client Signs P256

The client constructs a **74-byte preimage**:

```
userIdHash (32 bytes) || tpkMHash (32 bytes) || validUntil (8 bytes BE) || txIndex (2 bytes BE)
```

This preimage is SHA-256 hashed, then signed with the user's P256 private key (the same key whose
public half is stored on L1).

### 3. Backend Verification & Schnorr Signing

The client sends a `POST /fees/api/fpc/sponsor` (or via the unified `/fee` endpoint) with:

```json
{
  "userIdHash": "0x...",
  "tpkMHash": "0x...",
  "p256Signature": "0x... (64 bytes, r||s)",
  "gasEstimate": "1000000"
}
```

The backend (`ObsidionFPCService.approveSponsor`):

1. **Looks up enrollment** on L1 via `EnrollmentPortalClient.getEnrollment(userIdHash)` — rejects if
   not active.
2. **Checks rate limit** — `checkUserRateLimit(userIdHash)` returns the next `txIndex` (0-based) or
   `null` if 20/day exceeded.
3. **Reconstructs the P256 preimage** (74 bytes), SHA-256 hashes it, and **verifies the P256
   signature** against the enrolled public key. // TODO: change this one
4. **Computes maxFee** = `gasEstimate + (gasEstimate × gasBufferPercent / 100)` (default 10%
   buffer).
5. **Schnorr-signs the approval** — computes
   `Poseidon2([validUntil, txIndex, userIdHash, tpkMHash], SPONSOR_SELECTOR)` and signs with the
   operator's Grumpkin key.

Response:

```json
{
  "signature": "<base64 64-byte Schnorr sig>",
  "validUntil": 1710700000,
  "txIndex": 3,
  "userIdHash": "0x1234...",
  "maxFee": "1100000"
}
```

### 4. Client Builds Payment Method & Submits Tx

The client constructs an `AppAttestFeePaymentMethod` which builds an `ExecutionPayload` calling:

```
fee_entrypoint_sponsor(max_fee, nonce, signature[64], valid_until, tx_index, user_id_hash)
```

### 5. On-Chain Verification

The `ObsidionFPC` contract:

1. **Derives `tpk_m_hash`** from `msg_sender` via `get_public_keys(msg_sender).tpk_m` →
   `Poseidon2([tpk_m.x, tpk_m.y], 2)`.
2. **Reads the operator's Grumpkin public key** from immutable storage (`Config`).
3. **Verifies the Schnorr signature** by reconstructing
   `Poseidon2([valid_until, tx_index, user_id_hash, tpk_m_hash], SPONSOR_SELECTOR)` and checking the
   signature against the operator pubkey.
4. **Pushes a nullifier** (same hash) to prevent replay.
5. **Sets a teardown function** `_sponsor_teardown(max_fee)` which asserts the actual transaction
   fee does not exceed `max_fee`.
6. **Sets the FPC as fee payer** via `context.set_as_fee_payer()`.

---

## Quote Flow

The quote flow lets any user pay for transactions using a token (e.g. USDC). The operator signs a
price quote, and the user authorizes a token transfer to the operator.

### 1. Backend Generates Signed Quote

The client requests a quote via
`GET /fees/api/fpc/quote?user=<addr>&accepted_asset=<addr>&fj_amount=<u128>` (or via the unified
`/fee` endpoint).

The backend (`ObsidionFPCService.getQuote`):

1. **Gets exchange rate** from the configured `PriceProvider` (either `StaticPriceProvider` or
   `CoinGeckoPriceProvider`).
2. **Computes `aaPaymentAmount`** (the token amount the user must pay):
   ```
   aaPaymentAmount = ceil(fjAmount × rateNum × (10000 + feeBips) / (rateDen × 10000))
   ```
   Where `feeBips` is the operator margin in basis points (e.g. 20 = 0.2%).
3. **Sets `validUntil`** = `now + validitySeconds` (default 300s / 5 minutes).
4. **Schnorr-signs the quote** — computes:
   ```
   Poseidon2([fpcAddress, acceptedAsset, fjFeeAmount, aaPaymentAmount, validUntil, userAddress], QUOTE_SELECTOR)
   ```
   and signs with the operator's Grumpkin key.

Response:

```json
{
  "acceptedAsset": "0x...",
  "fjAmount": "1000000",
  "aaPaymentAmount": "1002000",
  "validUntil": 1710700300,
  "signature": "<hex 64-byte Schnorr sig>"
}
```

### 2. Client Builds Payment Method & Submits Tx

The client constructs a `QuoteFPCFeePaymentMethod` which:

1. **Creates an auth witness** for the token transfer (`transfer_private_to_private` from the user
   to the operator, called by the FPC contract).
2. **Builds an `ExecutionPayload`** calling:
   ```
   fee_entrypoint_quote(accepted_asset, authwit_nonce, fj_fee_amount, aa_payment_amount, valid_until, quote_sig[64])
   ```

### 3. On-Chain Verification

The `ObsidionFPC` contract:

1. **Reads the operator's Grumpkin public key** from immutable storage.
2. **Verifies the Schnorr signature** by reconstructing
   `Poseidon2([this_address, accepted_asset, fj_fee_amount, aa_payment_amount, valid_until, sender], QUOTE_SELECTOR)`
   and checking against the operator pubkey.
3. **Pushes a nullifier** (the quote hash) to prevent replay.
4. **Executes the token transfer**:
   `Token::at(accepted_asset).transfer_private_to_private(sender, operator, aa_payment_amount, authwit_nonce)`.
5. **Sets the FPC as fee payer** via `context.set_as_fee_payer()`.

---

## Unified Endpoint

`POST /fees/api/fpc/fee` is the primary endpoint clients should use. It accepts a superset of both
sponsor and quote fields:

```json
{
  "user": "0x...",
  "acceptedAsset": "0x...",
  "fjAmount": "1000000",

  "userIdHash": "0x...",
  "tpkMHash": "0x...",
  "p256Signature": "0x...",
  "gasEstimate": "1000000",
  "validUntil": 1710700000
}
```

**Logic** (`ObsidionFPCService.getUnifiedFee`):

1. If sponsor credentials are present (`userIdHash`, `tpkMHash`, `p256Signature`, `gasEstimate`),
   attempt the sponsor flow.
2. If sponsor succeeds → return `{ flow: "sponsor", ... }`.
3. If sponsor fails with "Daily transaction limit exceeded" → **fall back to quote flow**
   automatically.
4. Any other sponsor error (bad signature, not enrolled) → propagate as an error.
5. If no sponsor credentials → go directly to the quote flow.
6. Quote flow → return `{ flow: "quote", ... }`.

The response includes a `flow` discriminator. On the client side,
`createPaymentMethodFromResponse()` consumes the response and returns the correct `FeePaymentMethod`
without the caller needing to branch on flow type:

```typescript
import { createPaymentMethodFromResponse } from "@obsidion/sdk"

const response = await fetch("/fees/api/fpc/fee", { method: "POST", body: ... })
const data = await response.json()

const paymentMethod = createPaymentMethodFromResponse({
  response: data,
  fpcAddress,
  gasSettings,
  sender,
  wallet,
})
```

---

## Cryptographic Details

| Primitive            | Curve / Algorithm     | Where Used                      | Details                                                                                                                                                                                                                                    |
| -------------------- | --------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **P256 (secp256r1)** | ECDSA over NIST P-256 | Client → Backend (sponsor flow) | Signs SHA-256 of 74-byte preimage: `userIdHash \|\| tpkMHash \|\| validUntil \|\| txIndex`. Verified against pubkey from L1 enrollment. Library: `@noble/curves/p256`.                                                                     |
| **Schnorr**          | Grumpkin curve        | Backend → Contract (both flows) | Signs Poseidon2 hash of approval/quote fields. 64-byte signature (`[u8; 64]`). Verified on-chain via `schnorr::assert_valid_signature`.                                                                                                    |
| **Poseidon2**        | BN254 field           | Hash construction (both flows)  | Domain-separated via function selector. Sponsor: `Poseidon2([validUntil, txIndex, userIdHash, tpkMHash], 0xa5ab8191)`. Quote: `Poseidon2([fpcAddress, acceptedAsset, fjFeeAmount, aaPaymentAmount, validUntil, userAddress], 0xa2a04078)`. |
| **SHA-256**          | —                     | P256 preimage hashing           | Standard SHA-256 over the 74-byte preimage before P256 signing.                                                                                                                                                                            |

### Domain Separators

| Selector           | Value        | Derived From                                                                                  |
| ------------------ | ------------ | --------------------------------------------------------------------------------------------- |
| `SPONSOR_SELECTOR` | `0xa5ab8191` | `FunctionSelector.fromSignature("fee_entrypoint_sponsor(u128,Field,[u8;64],u64,u16,Field)")`  |
| `QUOTE_SELECTOR`   | `0xa2a04078` | `FunctionSelector.fromSignature("fee_entrypoint_quote((Field),Field,u128,u128,u64,[u8;64])")` |

These selectors are used as the `separator` argument to `poseidon2_hash_with_separator` both in the
backend TypeScript and the on-chain Noir contract, ensuring signatures from one flow cannot be
replayed in the other.

### Nullifiers

Both flows push a nullifier to prevent replay:

- **Sponsor**: `Poseidon2([validUntil, txIndex, userIdHash, tpkMHash], SPONSOR_SELECTOR)` — same as
  the signed hash.
- **Quote**:
  `Poseidon2([fpcAddress, acceptedAsset, fjFeeAmount, aaPaymentAmount, validUntil, userAddress], QUOTE_SELECTOR)`
  — same as the signed hash.

---

## Configuration

### Environment Variables

| Variable                       | Required | Default                 | Description                                              |
| ------------------------------ | -------- | ----------------------- | -------------------------------------------------------- |
| `MERGE_FPC_PRIVATE_KEY`        | Yes      | —                       | Hex-encoded Grumpkin private key for Schnorr signing     |
| `MERGE_FPC_ADDRESS`            | Yes      | —                       | Aztec address of the deployed ObsidionFPC contract       |
| `MERGE_FPC_FEE_BIPS`           | No       | `20`                    | Operator margin in basis points (20 = 0.2%)              |
| `MERGE_FPC_VALIDITY_SECONDS`   | No       | `300`                   | Quote TTL in seconds                                     |
| `MERGE_FPC_GAS_BUFFER_PERCENT` | No       | `10`                    | Buffer added to gas estimate for sponsor maxFee          |
| `MERGE_FPC_RATE_NUM`           | No       | `1`                     | Static exchange rate numerator                           |
| `MERGE_FPC_RATE_DEN`           | No       | `1`                     | Static exchange rate denominator                         |
| `MERGE_FPC_USE_LIVE_PRICE`     | No       | `false`                 | Set to `"true"` to use CoinGecko for exchange rates      |
| `MERGE_FPC_OPERATOR_ADDRESS`   | No       | FPC address             | Aztec address that receives token payments in quote flow |
| `COIN_GECKO_API_KEY`           | No       | —                       | Required if `MERGE_FPC_USE_LIVE_PRICE` is `true`         |
| `ENROLLMENT_PORTAL_ADDRESS`    | No       | `0x0`                   | L1 address of the EnrollmentPortal contract              |
| `L1_RPC_URL`                   | No       | `http://localhost:8545` | L1 RPC endpoint for enrollment lookups                   |
| `PORT`                         | No       | `5020`                  | HTTP server port                                         |

---

## Key Files

| File                                                                             | Description                                                                |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `packages/backend/fees/src/ObsidionFPC/ObsidionFPCService.ts`                    | Core service: `approveSponsor`, `getQuote`, `getUnifiedFee`                |
| `packages/backend/fees/src/ObsidionFPC/ObsidionSigner.ts`                        | Schnorr signing: `signSponsorApproval`, `signQuote` with Poseidon2 hashing |
| `packages/backend/fees/src/ObsidionFPC/types.ts`                                 | Request/response TypeScript interfaces                                     |
| `packages/backend/fees/src/appAttest/rateLimiter.ts`                             | In-memory rate limiter (20 tx/24h per user)                                |
| `packages/backend/fees/src/appAttest/enrollmentPortalClient.ts`                  | Viem client for reading L1 enrollment data                                 |
| `packages/backend/fees/src/quoteService/priceProvider.ts`                        | `StaticPriceProvider` and `CoinGeckoPriceProvider`                         |
| `packages/backend/fees/src/routes/mergeFPC.ts`                                   | Express routes: `/sponsor`, `/quote`, `/fee`                               |
| `packages/backend/fees/app.ts`                                                   | Service wiring and startup                                                 |
| `packages/aztec-contracts/contracts/fee_paying/obsidion_fpc/src/main.nr`         | Noir contract: `fee_entrypoint_sponsor`, `fee_entrypoint_quote`            |
| `packages/aztec-contracts/contracts/libs/fpc/src/lib.nr`                         | Shared Noir library: `verify_app_attest_approval`, `assert_valid_quote`    |
| `packages/aztec-contracts/src/feePaymentMethod/app_attest_fee_payment_method.ts` | Client-side `AppAttestFeePaymentMethod` class                              |
| `packages/aztec-contracts/src/feePaymentMethod/quote_fee_payment_method.ts`      | Client-side `QuoteFPCFeePaymentMethod` class                               |
| `packages/aztec-contracts/src/feePaymentMethod/unified_fee_helper.ts`            | `createPaymentMethodFromResponse` helper                                   |
| `packages/l1-bridge/contracts/EnrollmentPortal.sol`                              | L1 Solidity contract for user enrollment                                   |
