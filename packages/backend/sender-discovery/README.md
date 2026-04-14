# Sender Discovery Service

Solves Aztec's note discovery problem: receivers can't find incoming notes unless they know the
sender's address. This service lets senders announce transfers, and receivers poll to learn who
sent to them, then call `pxe.registerSender()`.

## Quick Start

```bash
# Start Postgres
pnpm db:up

# Run migrations
pnpm db:migrate

# Start service (port 5050)
pnpm start

# Run tests
pnpm test
```

## How It Works

1. **Device registration** (one-time, during account setup):
   - iOS device proves it's genuine via Apple App Attest
   - Device enrolls an Ed25519 public key bound to a **sender hash** (domain-separated SHA256)
   - Server stores the hash — never sees the raw sender address

2. **Transfer announcement** (after each successful send):
   - Sender encrypts their address with the recipient's tagging public key (Grumpkin ECDH)
   - Signs `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:<senderHash>:<recipientHash>` with Ed25519
   - Server verifies signature, stores the encrypted blob — cannot decrypt it

3. **Receiver polling** (periodic):
   - Receiver computes `SHA256("OBSIDION_SENDER_DISCOVERY:" + theirAddress)` as the lookup key
   - Polls `GET /transfers/<hash>?cursor=<lastId>`
   - Decrypts each `encryptedSender` using their tagging secret key
   - Verifies `hash(decryptedAddress) === senderHash` (integrity check)
   - Calls `pxe.registerSender(decryptedAddress)` for each valid sender

## API

### `POST /register`
Register a device key (one-time, requires App Attest in production).

```json
{
  "senderHash": "<64-char SHA256 hex>",
  "attestation": "<base64>",
  "keyId": "<base64>",
  "devicePublicKey": "<base64 ed25519 pubkey>"
}
```
`senderHash = SHA256("OBSIDION_SENDER_DISCOVERY:" + address.toLowerCase())`

Returns `201 { ok: true, deviceKeyId: 1 }`

### `POST /transfer`
Announce a transfer (Ed25519 signed, sender address encrypted).

```json
{
  "senderHash": "<64-char hex>",
  "recipientHash": "<64-char hex>",
  "encryptedSender": "<base64 Grumpkin ECDH encrypted payload>",
  "deviceKeyId": 1,
  "signature": "<base64 ed25519 signature>"
}
```
Signature message: `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:<senderHash>:<recipientHash>`

Returns `201 { ok: true }`

### `GET /transfers/:recipientHash?cursor=<id>`
Poll for new senders (no auth required).

Returns:
```json
{
  "transfers": [{ "id": 42, "senderHash": "<64-char hex>", "encryptedSender": "<base64>", "createdAt": 1713000000 }],
  "nextCursor": 42
}
```

### `GET /health`
Returns `{ "status": "ok", "service": "sender-discovery" }`

## Auth Model

| Layer | When | What |
|-------|------|------|
| App Attest | Registration only | Proves the device is a genuine iOS device running our app |
| Ed25519 signature | Every transfer | Proves the request comes from the registered device |
| Rate limiting | Always | IP-based: 10 registrations / 50 transfers per 15min, 30 polls per 1min |

In test mode (`APP_ATTEST_ENABLED=false`), App Attest is skipped but Ed25519 is still enforced.

## Privacy

- **Sender**: domain-separated hash in DB, raw address encrypted with recipient's tagging public key
- **Recipient**: domain-separated hash — server never sees raw recipient addresses
- **Server**: sees only opaque hashes and encrypted blobs — cannot learn who sent to whom
- **Encryption**: Grumpkin ECDH + XChaCha20-Poly1305 (authenticated encryption)

### What the server sees

| Data | Before (v1) | After (v2) |
|------|-------------|------------|
| Registration | raw `senderAddress` | `senderHash` (SHA256 with domain separator) |
| Transfer sender | raw `senderAddress` | `senderHash` + `encryptedSender` (opaque blob) |
| Transfer recipient | bare `SHA256(address)` | domain-separated `SHA256(address)` |
| Poll response | raw `senderAddress` | `senderHash` + `encryptedSender` |

### Honest limitations

- **Pseudonymous graph**: Server can still build a structural graph from `(senderHash, recipientHash, timing, frequency)` — it loses identity mapping but retains metadata
- **Cross-service deanonymization**: An operator running both ens-gateway and sender-discovery can precompute hashes from known addresses to unmask users
- See `PRIVACY_REFACTOR_PLAN.md` for the full threat model

## Database

Postgres on port 5434. Two tables:

- `transfer_events` (Drizzle ORM) — sender hashes + encrypted payloads, cursor-based polling
- `device_keys` (raw pg.Pool) — enrolled Ed25519 device keys with revocation support

Network-siloed via `network` column (sandbox/testnet/mainnet).
Transfer events are automatically cleaned up after 30 days.

## Migrations

- `001_create.sql` — Initial schema (transfer_events + device_keys)
- `002_privacy.sql` — Privacy refactor (sender_address → sender_hash, add encrypted_sender)

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `5050` | Server port |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5434/sender_discovery` | Postgres connection |
| `APP_ATTEST_ENABLED` | `true` | Set to `false` for dev/sandbox |
| `NETWORK` | `sandbox` | Network scope for data isolation |

## Remaining TODOs

- [ ] Wire `registerDevice()` into actual account creation (currently uses dummy App Attest attestation)
- [ ] Thread `taggingSecretKey` from account master secret through `useAsset` → `SenderDiscoveryService`
- [ ] Future: ens-gateway privacy (PIR, encrypted tag resolution, or decentralized resolution)
- [ ] Consider salted hashing or per-user salt to prevent cross-service hash correlation

## Scope

This is a **mobile-only v1**. The sender side (registration + announcement) requires iOS App Attest.
The receiver side (polling) is cross-platform — any client can poll and call `registerSender()`.
