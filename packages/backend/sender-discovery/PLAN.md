# Plan: sender-discovery Service

## Context

In Aztec, receivers can't discover incoming notes unless they've called `pxe.registerSender(senderAddress)`. But they don't know who sent them something — chicken-and-egg problem. This service solves it: senders announce transfers, receivers poll for new senders, then register them with their PXE.

## Scope: Mobile-only v1

This is a **mobile-only rollout**. The sender-side integration (announcement + App Attest registration) is iOS-only because:
- App Attest is an Apple API — no Android or web equivalent in v1
- The only active send path is the SwiftUI `NativeSendFundsContactView` in `app/(tabs)/index.tsx`

The receiver-side polling (`SenderDiscoveryService` in SDK) works cross-platform — any client can poll `GET /transfers/:recipientHash` and call `pxe.registerSender()`. No auth needed on the read path.

Web/non-iOS callers cannot announce transfers in v1. A cross-platform strategy (e.g. server-verified txHash) can be added later without API changes.

## Architecture

**Server**: Standalone Express service at `packages/backend/sender-discovery/` (port 5040), PostgreSQL storage. `transfer_events` uses Drizzle ORM; `device_keys` uses raw `pg.Pool` queries (following the `PgAppAttestStore` pattern from ens-gateway).

**Privacy**: Recipient lookup key is `SHA256(recipientAddress)` — pseudonymized (unsalted, linkable if address is known). Sender addresses are stored and returned in **plaintext** — the server can see all sender addresses but not raw recipient addresses. Acceptable for v1.

**Auth**: App Attest (one-time) enrolls an Ed25519 device signing key bound to the sender's L2 address. Each `POST /transfer` is signed with the enrolled device key — cheap Ed25519 verification, no per-transfer App Attest.

**Transport**: REST polling with cursor-based incremental fetches.

## Device Key Authentication

**Attest once, sign every transfer** with an enrolled Ed25519 device key.

### Phase 1: Registration (one-time, during account setup)
- `POST /register` — device proves it's real via App Attest, enrolls an Ed25519 public key
- Client generates an Ed25519 keypair, stores private key in iOS Keychain (see "Device Key Storage" below)
- Client sends: `{ senderAddress, attestation, keyId, devicePublicKey }`
- **Server derives the challenge itself**: `clientDataHash = SHA256("OBSIDION_SENDER_DISCOVERY_V1:REGISTER:<senderAddress lowercase>:<devicePublicKey base64>")`
- Server verifies App Attest attestation against the server-derived `clientDataHash` — this binds the attestation to this specific address + key pair
- Stores `(senderAddress, appAttestKeyId, devicePublicKey)` in `device_keys`, returns a `deviceKeyId` (the DB row id) for future reference

### Phase 2: Transfer authentication (every announcement)
- `POST /transfer` is signed with the enrolled Ed25519 key, identified by `deviceKeyId`
- Server looks up device key by `deviceKeyId`, verifies it belongs to `senderAddress` and is not revoked
- Verifies Ed25519 signature
- Rejects if key not found, revoked, wrong sender, or invalid signature

### Why this is better than bare existence check
- **Authenticates every write** — can't just POST from any client that knows a registered address
- **Supports multiple devices per sender** — each device enrolls its own key
- **Cheap verification** — Ed25519 verify is ~microseconds, no App Attest crypto per transfer
- **Revocable** — `revoked_at` column allows disabling compromised device keys

### Test mode
When `APP_ATTEST_ENABLED=false` (dev/sandbox), registration skips App Attest verification but still enrolls the device key. Ed25519 signature is still required on transfers.

## Device Key Storage (iOS)

The Ed25519 private key is the per-transfer authenticator — it must be stored securely.

**Storage**: iOS Keychain via `react-native-keychain` (or the existing `react-native-keys` JSI module at `packages/mobile/obsidion/react-native-keys/`). Stored as a JSON blob `{ privateKey: "<base64>", deviceKeyId: <int> }`, keyed by `senderAddress`, access control `kSecAttrAccessibleAfterFirstUnlock`.

**Risk**: `@noble/curves/ed25519` is pure JS and should work under Hermes, but hasn't been verified in this codebase. If it doesn't work, fallback is a JSI native Ed25519 module.

**Lifecycle**:
- **Account creation**: generate Ed25519 keypair → store private key + `deviceKeyId` in Keychain → call `POST /register`
- **App reinstall / new device**: Keychain is wiped → generate new keypair → call `POST /register` again (enrolls a new device key, old one stays valid until explicitly revoked)
- **Device lost**: user can revoke the old device key via a future `POST /revoke` endpoint (not in v1 — acceptable since bogus announcements are harmless)
- **Multiple devices**: each device enrolls its own key. `device_keys` table supports multiple rows per `sender_address`

## Note Discovery After registerSender

`registerSender()` only writes to the PXE's sender address book — it doesn't immediately trigger note sync. Notes surface through the normal flow:

1. `registerSender(X)` adds X to the address book
2. On the next L2 block, `BlockSynchronizer` wipes the `ContractSyncService` cache (`contract_sync_service.ts:126`)
3. The next `balance_of_private().simulate()` call triggers `ensureContractSynced` → `syncState` → `sync_state` utility
4. `sync_state` fetches tagged logs from **all registered senders** (including the newly added one) via `LogService.fetchTaggedLogs`
5. Notes from the new sender are decrypted and stored

**Important**: `useAsset.ts` does NOT poll balances on a timer — it loads on mount and on service changes. So notes won't appear until the user triggers a balance refresh (tab switch, pull-to-refresh, or app foreground). This is an existing limitation, not introduced by this plan. The polling service could optionally trigger a balance refresh after discovering new senders, but that's a v2 enhancement.

## API

### Encoding conventions
- `senderAddress`: `0x`-prefixed 64-char hex (e.g. `0x1a2b...`), always lowercased in signed messages
- `recipientHash`: bare 64-char hex, no `0x` prefix (raw SHA-256 output)
- `devicePublicKey`: base64-encoded Ed25519 public key (32 bytes → 44 chars)
- `signature`: base64-encoded Ed25519 signature (64 bytes → 88 chars)

### `POST /register` — Device registration (one-time)
Body:
```json
{
  "senderAddress": "0x...",
  "attestation": "<base64 CBOR attestation>",
  "keyId": "<base64 app attest key id>",
  "devicePublicKey": "<base64 ed25519 public key>"
}
```
- Server derives `clientDataHash = SHA256("OBSIDION_SENDER_DISCOVERY_V1:REGISTER:<senderAddress lowercase>:<devicePublicKey base64>")`
- Verifies App Attest attestation against the server-derived challenge
- Stores `(senderAddress, keyId, devicePublicKey)` in `device_keys`
- Returns `201 { ok: true, deviceKeyId: <id> }`

### `POST /transfer` — Sender announces a transfer
Body:
```json
{
  "senderAddress": "0x...",
  "recipientHash": "<64-char hex, no 0x prefix>",
  "deviceKeyId": 1,
  "signature": "<base64 ed25519 signature>"
}
```
Signature message: `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:<senderAddress lowercase>:<recipientHash lowercase>`
- Looks up device key by `deviceKeyId`, verifies it belongs to `senderAddress` and `revoked_at IS NULL`
- Verifies Ed25519 signature over the message bytes (UTF-8 encoded)
- Upserts (sender, recipientHash) — idempotent, refreshes `created_at`
- Returns `201 { ok: true }`

Note: no timestamp in the signed message or request body. The server uses `created_at` (server-generated) for the response. Replay of the same (sender, recipient) pair is harmless due to the upsert — it just refreshes `created_at` on the same row.

### `GET /transfers/:recipientHash?cursor=<id>`
Receiver polls for new senders. Returns:
```json
{
  "transfers": [{ "id": 42, "senderAddress": "0x...", "createdAt": 1713000000 }],
  "nextCursor": 42
}
```
- `cursor` is the last `id` the client received (server-generated, monotonic)
- Returns events with `id > cursor`, ordered by `id ASC`, limit 100
- Client stores `nextCursor` locally for incremental polling
- Empty result: `{ "transfers": [], "nextCursor": <input cursor or null if no cursor provided> }`
- No auth required — recipientHash is already blinded

### `GET /health`
Returns `{ "status": "ok", "service": "sender-discovery" }`

## DB Schema

### transfer_events (Drizzle ORM — `src/db/schema.ts`)
```
transfer_events
  id              SERIAL PK
  sender_address  VARCHAR(66)  NOT NULL
  recipient_hash  VARCHAR(64)  NOT NULL
  created_at      TIMESTAMPTZ  DEFAULT now()

  INDEX (recipient_hash, id)                 -- cursor-based polling lookup
  UNIQUE (sender_address, recipient_hash)    -- dedup per sender-recipient pair
```

### device_keys (raw pg.Pool queries — `src/stores/DeviceKeyStore.ts`)
```
device_keys
  id                   SERIAL PK    -- this is the deviceKeyId returned to client
  sender_address       VARCHAR(66)  NOT NULL
  app_attest_key_id    VARCHAR(128) NOT NULL
  device_public_key    TEXT         NOT NULL   -- base64 Ed25519 public key
  created_at           TIMESTAMPTZ  DEFAULT now()
  revoked_at           TIMESTAMPTZ  NULL

  INDEX (sender_address)
  UNIQUE (app_attest_key_id)
  UNIQUE (sender_address, device_public_key)
```

Docker Postgres on port 5434 (5432=ens-gateway, 5433=email-registry).

**Note on upsert + cursor**: When a sender re-announces (upsert refreshes `created_at`), the `id` stays the same. This is correct — the receiver already got this sender from a previous poll and called `registerSender` once. Re-announcing doesn't need to re-notify.

## Files to Create

### Backend service
| File | Based on |
|------|----------|
| `sender-discovery/app.ts` | `paylinkStorage/app.ts` |
| `sender-discovery/package.json` | `email-registry/package.json` (add `@noble/curves`, `cbor-x`) |
| `sender-discovery/tsconfig.json` | `email-registry/tsconfig.json` |
| `sender-discovery/docker-compose.yml` | `email-registry/docker-compose.yml` (port 5434) |
| `sender-discovery/src/db/schema.ts` | `email-registry/src/db/schema.ts` (transfer_events only) |
| `sender-discovery/src/db/index.ts` | `email-registry/src/db/index.ts` |
| `sender-discovery/src/db/migrations/001_create.sql` | new (both tables) |
| `sender-discovery/src/services/AppAttestVerifier.ts` | copy from `ens-gateway/src/services/AppAttestVerifier.ts` |
| `sender-discovery/src/stores/DeviceKeyStore.ts` | new, raw pg.Pool queries (follows `PgAppAttestStore` pattern) |
| `sender-discovery/src/validation/schemas.ts` | new (Zod) |
| `sender-discovery/src/middleware/validation.ts` | copy from `paylinkStorage/src/middleware/validation.ts` |
| `sender-discovery/src/routes/transfers.ts` | new (POST /transfer, GET /transfers/:hash) |
| `sender-discovery/src/routes/register.ts` | new (POST /register) |

### Client-side
| File | Purpose |
|------|---------|
| `sdk/src/services/SenderDiscoveryService.ts` | `computeRecipientHash()`, `pollOnce()`, `startPolling()`, `stopPolling()`. Receiver-side only. Cross-platform. |
| `mobile/wallet-mobile/src/utils/senderDiscovery.ts` | `registerDevice()`, `announceTransfer()` — signs with device Ed25519 key and POSTs. Mobile-only (needs Keychain). |

### Files to Modify
| File | Change |
|------|--------|
| `mobile/wallet-mobile/app/(tabs)/index.tsx:549` | After `await result.txPromise` in `handleConfirmSend`, fire-and-forget `announceTransfer()` |
| `mobile/wallet-mobile/src/config.ts` | Add `SENDER_DISCOVERY_URL` constant |
| `pnpm-workspace.yaml` | Add `- packages/backend/sender-discovery` |
| `packages/backend/package.json` | Add `pnpm --prefix sender-discovery typecheck` to the `typecheck` script |
| `CLAUDE.md` backend services section | Add sender-discovery entry |

## Sender-Side Hook Point

**`app/(tabs)/index.tsx` line 549** — inside `handleConfirmSend`. This is the only active send path (the SwiftUI `NativeSendFundsContactView` flow). `await result.txPromise` resolves here after the tx is confirmed on-chain. `recipientAddress` and `obsidionAccount` are already in scope.

```
// After line 549: await result.txPromise
announceTransfer(myAddress, recipientAddress).catch(console.warn)
// announceTransfer reads deviceKeyId + private key from Keychain, signs, POSTs
```

Note: `TransactionCompletionModal.tsx` and `SendFlowModal` exist but are dead code — only used by `HomeScreen.tsx` / `AccountScreen.tsx` which are not mounted in the Expo Router app.

## Changes to existing hooks

**None needed.** The existing hooks and services don't need modification:

- **`useAsset.ts`** — No changes. Loads balance on mount and service changes. Once `registerSender` is called, the next balance load triggers PXE sync and discovers new notes.
- **`useTokenAction.ts`** — No changes. Thin wrapper, wrong timing for announcement.
- **`TokenService.ts`** — No changes. `sendToken()` stays as-is. Announcement happens in the UI layer after tx confirmation.

## Implementation Order

1. **Backend service** (self-contained, testable independently)
   - DB schema + migrations + docker-compose (both tables)
   - App Attest verifier (copy from ens-gateway, attestation only)
   - Device key store (`DeviceKeyStore.ts` — raw pg.Pool, follows `PgAppAttestStore` pattern)
   - Ed25519 signature verification via `@noble/curves/ed25519`
   - Zod validation schemas + middleware
   - Route handlers (POST /register, POST /transfer, GET /transfers)
   - App entry point
   - TTL cleanup (setInterval, delete transfer_events >30 days old)

2. **Monorepo wiring**
   - Add `- packages/backend/sender-discovery` to `pnpm-workspace.yaml`
   - Add `pnpm --prefix sender-discovery typecheck` to `packages/backend/package.json` typecheck script

3. **SDK polling service** (`SenderDiscoveryService.ts`)
   - `computeRecipientHash(address)` — `SHA256(address)`
   - `pollOnce(pxe, myAddress)` — GETs new senders, calls `pxe.registerSender()` for each
   - `startPolling(intervalMs)` / `stopPolling()`

4. **Mobile sender utility** (`senderDiscovery.ts`)
   - Generate Ed25519 keypair via `@noble/curves/ed25519`
   - Store `{ privateKey, deviceKeyId }` as JSON in iOS Keychain, keyed by `senderAddress`
   - `registerDevice(senderAddress, attestation, keyId)` — calls `POST /register`, stores returned `deviceKeyId`
   - `announceTransfer(senderAddress, recipientAddress)` — reads keypair + `deviceKeyId` from Keychain, signs message, calls `POST /transfer`

5. **Wire into mobile send flow** (`app/(tabs)/index.tsx` → `handleConfirmSend`)
   - After `await result.txPromise` at line 549, fire-and-forget `announceTransfer()`

6. **Wire into mobile account setup** — call `registerDevice()` during account creation

7. **Wire into mobile wallet init** — start `SenderDiscoveryService.startPolling()`

## Key Patterns to Reuse (not duplicate)

- **`AppAttestVerifier.verifyAttestation()`** from `ens-gateway/src/services/` — copy as-is, self-contained
- **`@noble/curves/ed25519`** for signing + verification — `@noble/curves` already used by `AppAttestVerifier` for P256
- **`PgAppAttestStore` pattern** from `ens-gateway/src/stores/` — raw pg.Pool queries with typed interfaces. Adapted as `DeviceKeyStore`.
- **Zod `validateRequest` middleware** — copy from paylinkStorage (small, no cross-dependency)
- **Drizzle+Pool setup** — follow email-registry pattern for `transfer_events`

## Verification

1. `docker compose up -d` → Postgres starts on 5434
2. Run migration → both tables created
3. `pnpm start` → server on 5040, `/health` returns ok
4. Manual test: register a device key (with test-mode App Attest), sign + POST a transfer, GET it back by recipientHash with cursor
5. Test re-registration: new keypair for same address → new `device_keys` row, old key still works
6. Test empty poll: GET with high cursor → `{ "transfers": [], "nextCursor": null }`
7. `pnpm test` → unit tests (App Attest verification, Ed25519 sign/verify, validation, cursor pagination) + integration tests (supertest)
8. `pnpm typecheck` from `packages/backend/` → includes sender-discovery, no errors
9. Verify `pnpm-workspace.yaml` includes the new package
