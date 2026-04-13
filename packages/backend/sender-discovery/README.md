# Sender Discovery Service

Solves Aztec's note discovery problem: receivers can't find incoming notes unless they know the
sender's address. This service lets senders announce transfers, and receivers poll to learn who
sent to them, then call `pxe.registerSender()`.

## Quick Start

```bash
# Start Postgres
pnpm db:up

# Run migration
pnpm db:migrate

# Start service (port 5050)
pnpm start

# Run tests
pnpm test
```

## How It Works

1. **Device registration** (one-time, during account setup):
   - iOS device proves it's genuine via Apple App Attest
   - Device enrolls an Ed25519 public key bound to its L2 sender address
   - Server stores the key in `device_keys` table

2. **Transfer announcement** (after each successful send):
   - Sender signs `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:<senderAddress>:<recipientHash>` with Ed25519
   - Server verifies signature against the enrolled device key
   - Server stores the announcement in `transfer_events`

3. **Receiver polling** (periodic):
   - Receiver computes `SHA256(theirAddress)` as the lookup key
   - Polls `GET /transfers/<hash>?cursor=<lastId>`
   - For each new sender, calls `pxe.registerSender(senderAddress)`
   - Notes surface automatically on next balance check (PXE sync)

## API

### `POST /register`
Register a device key (one-time, requires App Attest in production).

```json
{
  "senderAddress": "0x...",
  "attestation": "<base64>",
  "keyId": "<base64>",
  "devicePublicKey": "<base64 ed25519 pubkey>"
}
```
Returns `201 { ok: true, deviceKeyId: 1 }`

### `POST /transfer`
Announce a transfer (Ed25519 signed).

```json
{
  "senderAddress": "0x...",
  "recipientHash": "<64-char hex sha256>",
  "deviceKeyId": 1,
  "signature": "<base64 ed25519 signature>"
}
```
Signature message: `OBSIDION_SENDER_DISCOVERY_V1:TRANSFER:<senderAddress>:<recipientHash>`

Returns `201 { ok: true }`

### `GET /transfers/:recipientHash?cursor=<id>`
Poll for new senders (no auth required).

Returns:
```json
{
  "transfers": [{ "id": 42, "senderAddress": "0x...", "createdAt": 1713000000 }],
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

- **Recipient**: pseudonymized via `SHA256(address)` — server never sees raw recipient addresses
- **Sender**: stored and returned in plaintext

## Database

Postgres on port 5434. Two tables:

- `transfer_events` (Drizzle ORM) — sender announcements, cursor-based polling
- `device_keys` (raw pg.Pool) — enrolled Ed25519 device keys with revocation support

Transfer events are automatically cleaned up after 30 days.

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `5050` | Server port |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5434/sender_discovery` | Postgres connection |
| `APP_ATTEST_ENABLED` | `true` | Set to `false` for dev/sandbox |

## Scope

This is a **mobile-only v1**. The sender side (registration + announcement) requires iOS App Attest.
The receiver side (polling) is cross-platform — any client can poll and call `registerSender()`.
