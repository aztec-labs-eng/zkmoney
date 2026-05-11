# Privacy Refactor: Encrypted Sender Addresses

## Problem

The sender-discovery server currently learns too much:

1. **Registration**: stores raw `senderAddress` in `device_keys` → server has a table of all user addresses
2. **Transfer**: `senderAddress` in plaintext, `recipientHash = SHA256(recipientAddress)` → server can hash every registered address to unmask recipients
3. **Polling**: returns `senderAddress` in plaintext → server sees the social graph

## Goal

- Server never sees raw sender addresses
- Only the intended recipient can learn who sent to them
- Server can still verify device key ownership and relay announcements

## Design

### Core idea

Reuse the existing **tagging keypair** (Grumpkin curve, already stored in ens-gateway per user) for ECDH encryption. No new key type needed.

When sending:
1. Sender fetches recipient's `taggingPublicKey` from ens-gateway (already returned by `resolveTag()` internally, just not exposed in HTTP response yet)
2. Sender does Grumpkin ECDH: generate ephemeral key, compute shared secret with recipient's tagging public key
3. Encrypt own address with the derived symmetric key
4. Server stores only the ciphertext — can't decrypt without recipient's tagging secret key
5. Recipient polls, decrypts using their tagging secret key, calls `registerSender()`

**Security note on reusing tsk_m**: This refactor elevates the tagging secret key from "effectively unused" to "decrypts sender-discovery payloads." It doesn't protect funds (those are guarded by the signing key), but a compromised `tsk_m` would let an attacker learn who sent to the victim. This change in sensitivity should be documented.

### What the server sees (before vs after)

| Data | Before | After |
|------|--------|-------|
| Registration | raw `senderAddress` | `senderHash = hash(senderAddress)` |
| Transfer sender | raw `senderAddress` | `senderHash` (for auth) + `encryptedSender` (opaque blob) |
| Transfer recipient | `SHA256(recipientAddress)` | `computeHash(recipientAddress)` (domain-separated, unchanged logic) |
| Poll response | raw `senderAddress` | `encryptedSender` (only recipient can decrypt) |

## Crypto

**Grumpkin ECDH** — same curve used by Aztec for tagging. Already available via `@aztec/foundation/crypto/grumpkin`.

### Hash canonicalization

All address hashing MUST use a domain separator and lowercased address:

```
SHA256("OBSIDION_SENDER_DISCOVERY:" + address.toLowerCase())
```

The domain separator prevents cross-service hash correlation — if another service also hashes addresses with plain `SHA256(address)`, the hashes won't match. A single domain separator for all ops in this service (registration + transfer) is sufficient.

This is a change from the current implementation which uses bare `SHA256(address.toLowerCase())`. Both `senderDiscovery.ts` and `SenderDiscoveryService.ts` need updating.

### Encryption scheme

```
// Sender encrypts their address for the recipient
ephemeralKey = GrumpkinScalar.random()
ephemeralPub = Grumpkin.mul(Grumpkin.generator, ephemeralKey)
sharedPoint = Grumpkin.mul(recipientTaggingPubKey, ephemeralKey)
symmetricKey = SHA256(sharedPoint.x.toBuffer())
nonce = random(24)
ciphertext = xchacha20poly1305(symmetricKey, nonce).encrypt(UTF8(senderAddress))
encryptedSender = base64(ephemeralPub.toCompressedBuffer() || nonce || ciphertext)

// Recipient decrypts
parse encryptedSender → ephemeralPubCompressed (32 bytes), nonce (24 bytes), ciphertext
ephemeralPub = Point.fromCompressedBuffer(ephemeralPubCompressed)  // validates curve membership
sharedPoint = Grumpkin.mul(ephemeralPub, myTaggingSecretKey)
symmetricKey = SHA256(sharedPoint.x.toBuffer())
senderAddress = xchacha20poly1305(symmetricKey, nonce).decrypt(ciphertext)
```

**Critical**: Use `Point.fromCompressedBuffer()` (32 bytes) NOT `Point.fromBuffer()` (64 bytes):
- `fromCompressedBuffer()` reconstructs from x+sign via the curve equation → **validates curve membership**
- `fromBuffer()` just reads x/y without validation → accepts invalid points → potential ECDH attack
- Compressed format is also smaller (32 bytes vs 64 bytes)

**Libraries needed**:
- `Grumpkin` from `@aztec/foundation/crypto/grumpkin` — ECDH
- `GrumpkinScalar`, `Point` from `@aztec/foundation/curves/grumpkin` — key types
- `xchacha20poly1305` from `@noble/ciphers/chacha` — authenticated encryption
- `sha256` from `@noble/hashes/sha256` — key derivation

### Why tagging key and not a new key

- `taggingPublicKey` is already stored per user in ens-gateway `users` table
- `resolveTag()` already returns it internally — just needs exposing in the HTTP response
- Client already derives the tagging secret key from the master secret (`sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])`)
- No new key generation, no new storage, no ens-gateway schema migration

## ens-gateway Changes (minimal)

The only change: expose `taggingPublicKey` in the `resolveL2` HTTP response.

**`src/routes/resolveL2.ts`** — currently:
```ts
res.json({ l2Address: resolution.l2Address, rollupId: resolution.rollupId })
```
Change to:
```ts
res.json({
  l2Address: resolution.l2Address,
  rollupId: resolution.rollupId,
  taggingPublicKey: resolution.taggingPublicKey,
})
```

`TagResolution` already has `taggingPublicKey` — no interface or store changes needed.

**No migration needed.** The data is already there.

## API Changes

### `POST /register`

Before:
```json
{ "senderAddress": "0x...", "attestation": "...", "keyId": "...", "devicePublicKey": "..." }
```

After:
```json
{ "senderHash": "<64-char SHA256 hex>", "attestation": "...", "keyId": "...", "devicePublicKey": "..." }
```

- `senderHash = SHA256("OBSIDION_SENDER_DISCOVERY:" + senderAddress.toLowerCase())` — computed client-side
- Server stores `senderHash` instead of raw address in `device_keys`
- Challenge derivation: `SHA256("OBSIDION_SENDER_DISCOVERY_V1:REGISTER:<senderHash>:<devicePublicKey>")`
- Server never learns the raw address

### `POST /transfer`

Before:
```json
{ "senderAddress": "0x...", "recipientHash": "...", "deviceKeyId": 1, "signature": "..." }
```

After:
```json
{ "senderHash": "<64-char hex>", "recipientHash": "...", "encryptedSender": "<base64>", "deviceKeyId": 1, "signature": "..." }
```

- Server verifies `deviceKey.senderHash === request.senderHash` (ownership check via hash)
- Signature message: `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:<senderHash>:<recipientHash>`
- Server stores `encryptedSender` as opaque blob — can't decrypt it

### `GET /transfers/:recipientHash`

Before:
```json
{ "transfers": [{ "id": 42, "senderAddress": "0x...", "createdAt": 1713000000 }] }
```

After:
```json
{ "transfers": [{ "id": 42, "senderHash": "<64-char hex>", "encryptedSender": "<base64>", "createdAt": 1713000000 }] }
```

**Integrity check on receiver side**: After decrypting `encryptedSender`, the receiver MUST verify `computeHash(decryptedAddress) === senderHash` before calling `registerSender()`. This prevents a malicious device from encrypting a different address under an authenticated `senderHash` — without this check, a device registered under Alice's hash could encrypt Bob's address and trick the recipient into registering the wrong sender.

## DB Schema Changes

### device_keys (sender-discovery)
```diff
- sender_address       VARCHAR(66)  NOT NULL
+ sender_hash          VARCHAR(64)  NOT NULL
```

### transfer_events (sender-discovery)
```diff
- sender_address  VARCHAR(66)  NOT NULL
+ sender_hash     VARCHAR(64)  NOT NULL
+ encrypted_sender TEXT        NOT NULL
```
Unique index: `(network, sender_hash, recipient_hash)`.

### ens-gateway
No schema changes — `tagging_public_key` already exists in `users` table.

## Crypto Module Location

The encrypt/decrypt functions are used by both:
- **Mobile sender** (`announceTransfer` in `wallet-mobile`)
- **SDK receiver** (`pollOnce` in `SenderDiscoveryService`)

The module **lives in the SDK** (`packages/sdk/src/utils/senderDiscoveryCrypto.ts`) since:
- SDK is a shared dependency of both front-core and mobile (via `front-core-mobile` wrapper)
- `@noble/ciphers` dependency goes in `packages/sdk/package.json`
- `@aztec/foundation` (for Grumpkin) is already an SDK dependency
- Mobile imports via `@obsidion/sdk` — no inverted dependency

```ts
// packages/sdk/src/utils/senderDiscoveryCrypto.ts
export function grumpkinEncrypt(plaintext: string, recipientPubKey: Point): string
export function grumpkinDecrypt(ciphertext: string, mySecretKey: GrumpkinScalar): string
```

## Files to Modify

### ens-gateway (1 file)
| File | Change |
|------|--------|
| `src/routes/resolveL2.ts` | Add `taggingPublicKey` to JSON response |

### SDK (4 files)
| File | Change |
|------|--------|
| `src/utils/senderDiscoveryCrypto.ts` | New: Grumpkin ECDH encrypt/decrypt (shared by sender + receiver) |
| `src/utils/index.ts` | Export `senderDiscoveryCrypto` so mobile can import via `@obsidion/sdk` |
| `src/services/SenderDiscoveryService.ts` | Decrypt `encryptedSender` in `pollOnce()`, verify `hash(decrypted) === senderHash`, accept tagging secret key in constructor |
| `package.json` | Add `@noble/ciphers` |

### front-core (2 files)
| File | Change |
|------|--------|
| `front-core/src/core/services/TagService.ts` | Add `taggingPublicKey` to `TagResolveResult` |
| `src/hooks/useAsset.ts` | Derive tagging secret key via `sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])`, pass the derived `GrumpkinScalar` to `SenderDiscoveryService` constructor. SDK stays decoupled from key derivation. |

### sender-discovery backend (6 files)
| File | Change |
|------|--------|
| `src/db/migrations/002_privacy.sql` | Alter tables: `sender_hash`, `encrypted_sender` |
| `src/db/schema.ts` | Update Drizzle schema |
| `src/stores/DeviceKeyStore.ts` | `senderAddress` → `senderHash` |
| `src/routes/register.ts` | Accept `senderHash` |
| `src/routes/transfers.ts` | Store/return `encryptedSender`, verify via `senderHash` |
| `src/validation/schemas.ts` | Update Zod schemas |

### mobile (2 files)
| File | Change |
|------|--------|
| `src/utils/senderDiscovery.ts` | Use `senderHash`, encrypt sender address, pass `taggingPublicKey` |
| `app/(tabs)/index.tsx` | Pass `taggingPublicKey` from `resolveL2` response to `announceTransfer()` |

### tests (1 file)
| File | Change |
|------|--------|
| `test/sender-discovery.test.ts` | Update for new schema + encrypted payloads |

## Implementation Order

1. **Crypto module in SDK** (`sdk/src/utils/senderDiscoveryCrypto.ts`) — Grumpkin ECDH encrypt/decrypt using compressed points, unit testable standalone
2. **ens-gateway** — expose `taggingPublicKey` in `resolveL2` response (1 line change)
3. **front-core** — add `taggingPublicKey` to `TagResolveResult`
4. **sender-discovery migration** — `sender_hash` + `encrypted_sender` schema
5. **sender-discovery routes** — update POST/GET handlers
6. **Mobile sender** — encrypt in `announceTransfer()`, pass `taggingPublicKey` from tag resolution
7. **SDK receiver** — decrypt in `pollOnce()`, accept tagging secret key
8. **front-core useAsset** — thread tagging secret key through to `SenderDiscoveryService`
9. **Update tests**

## Threat Model & Honest Limitations

### What this refactor achieves

- Plaintext addresses are fully removed from the sender-discovery database
- A compromised/leaked sender-discovery DB reveals only opaque hashes and encrypted blobs
- An attacker with only sender-discovery DB access cannot learn who sent to whom

### What this refactor does NOT solve

**Pseudonymous graph**: The server can still build a stable graph from `(senderHash, recipientHash, timing, frequency)`. It loses direct identity mapping but retains structural metadata.

**Operator with ens-gateway access**: If the same operator runs both ens-gateway and sender-discovery (current deployment):
- ens-gateway stores `tag → l2Address` mappings in plaintext
- Operator can precompute `SHA256("OBSIDION_SENDER_DISCOVERY:" + l2Address.toLowerCase())` for every tagged user
- This lets them deanonymize both `senderHash` and `recipientHash`

This refactor protects against DB leaks and service-level isolation, but not against a malicious operator with cross-service access.

### Note on tsk_m reuse

The tagging secret key (`tsk_m`) is unused at the Aztec protocol level — the protocol defines it but doesn't enforce its use in current versions. This is why we reuse it for off-protocol purposes (tag auth in ens-gateway, encryption here). A compromised `tsk_m` would leak sender-discovery payloads (who sent to the user) but cannot affect fund security (signing key is separate). No protocol-level sensitivity change.

### Future: ens-gateway privacy

To fully prevent operator deanonymization, the ens-gateway itself would need to not store plaintext addresses — e.g.:
- **Private information retrieval (PIR)**: client queries tags without revealing which tag they're looking up
- **Encrypted tag resolution**: server stores encrypted address, client decrypts locally
- **Decentralized resolution**: on-chain tag registry queried directly by clients (no server)

These are fundamentally harder problems and out of scope for this refactor.
