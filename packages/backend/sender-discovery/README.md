# Sender Discovery Service

Solves Aztec's note-discovery problem: a receiver can't find incoming notes unless they know the
sender's address. This service is an off-chain hint channel — a sender announces a transfer, the
recipient polls, decrypts the announcement locally, and calls `pxe.registerSender()` so their PXE
starts scanning for notes from that address.

**Posture: hint service, not authentication service.** Announcements are untrusted hints; on-chain
note sync is the integrity oracle. A spoofed announcement syncs no notes and self-cancels. The
receiver does not verify announcement contents — it just decrypts and registers, and PXE handles
the rest idempotently.

## What the server sees

| Field | Value | Notes |
| ----- | ----- | ----- |
| Sender identity | **Nothing.** | No senderHash, no address hash, no opaque per-sender ID. App Attest authenticates request origin at the device level, not the sender level. |
| Recipient identity | `recipientHash = SHA256("OBSIDION_SENDER_DISCOVERY:" + address.toLowerCase())` | Brute-forceable from a list of candidate addresses — accepted leak (see Threat model). |
| Payload | `encryptedSender` — ciphertext from Grumpkin ECDH + XChaCha20-Poly1305, targeted at recipient's tagging pubkey. | Server cannot decrypt. |
| Device | `appAttestKeyId` — opaque 44-char Base64 string, one per mobile install. | Unlinkable to any user; server has no binding to account or address. |
| Proof of origin | Apple App Attest assertion. | Per-request ECDSA-P256 signature over `SHA256(authenticatorData ‖ clientDataHash)` from the iOS Secure Enclave. |

## Architecture overview

```
┌───────────────────┐                            ┌──────────────────────┐
│ iOS sender        │                            │ sender-discovery     │
│ (wallet-mobile)   │                            │ backend              │
│                   │                            │                      │
│ 1. DCAppAttest    │                            │                      │
│    .generateKey() │                            │                      │
│ 2. attestKey(...) │                            │                      │
│ 3. POST /v2/      │                            │                      │
│    register   ────┼──── HTTPS + App Attest ─── │ verify attestation   │
│                   │                            │ → device_keys_v2 row │
│                   │                            │                      │
│ 4. send L2 tx     │                            │                      │
│ 5. generateAsser- │                            │                      │
│    tion + POST ─  │                            │                      │
│    /v2/transfer ──┼──── HTTPS + assertion ──── │ verify assertion     │
│                   │                            │ → transfer_events_v2 │
└───────────────────┘                            │                      │
                                                 │                      │
┌───────────────────┐                            │                      │
│ Cross-platform    │   GET /v2/transfers/       │                      │
│ receiver (SDK)    │  :recipientHash?cursor=… ──│ returns encrypted    │
│                   │                            │ blobs, no sender ID  │
│ decrypt + PXE     │                            │                      │
│ registerSender    │                            │                      │
└───────────────────┘                            └──────────────────────┘
```

## API

All authenticated endpoints require `X-App-Version: <major>.<minor>.<patch>` with the canonical
version grammar (`/^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/` — three
decimal integers, no leading zeros, no prerelease suffixes). The version string is cryptographically
bound into every signed preimage; a tampered header fails the signature check with `401`, not the
floor check.

### `POST /v2/register`

Enroll a device via App Attest. Also idempotent for lost-response recovery: a byte-for-byte
identical resubmission of the original attestation returns `200` with the existing `expiresAt`.

**Request:**

```json
{
  "appAttestKeyId": "<standard Base64, 44 chars>",
  "attestation": "<base64 CBOR attestation from DCAppAttestService.attestKey>"
}
```

**Flow:**

1. **Zod body validation** (middleware, before handler runs). Malformed body / missing fields /
   non-canonical `appAttestKeyId` → `400 { error: "Validation failed", details: [...] }`.
2. Parse `X-App-Version`. Absent/malformed → `400 { error: "version_header_missing" }`.
3. If `(network, appAttestKeyId)` already enrolled:
   - Revoked → `409 revoked`.
   - Submitted attestation matches the stored blob byte-for-byte → `200 { ok: true, expiresAt }`.
   - Otherwise → `409 key_already_enrolled`.
4. Compute `clientDataHash_register = SHA256("OBSIDION_SENDER_DISCOVERY_V2:REGISTER:" ‖ network ‖
   ":" ‖ appVersion ‖ ":" ‖ appAttestKeyId)`.
5. Run full App Attest attestation verification: CBOR decode, rpIdHash, signCount == 0, aaguid
   matches `AAGUID_PROD` or `AAGUID_DEV` (must match deployment's accepted environment),
   `credentialId == Base64Decode(appAttestKeyId)`, cert chain to Apple App Attest Root CA,
   nonce extension equals `SHA256(authData ‖ clientDataHash_register)`, `credentialPublicKey`
   from `authData` matches the leaf cert's `subjectPublicKey`. Failure → `401 bad_signature`.
6. Version floor check. Below `MIN_APP_VERSION` → `426 upgrade_required`.
7. Insert `device_keys_v2` row with ON CONFLICT DO NOTHING (concurrent-request race falls
   through to the step-3 byte-match path using the winner's stored row). Return `201 { ok: true,
   expiresAt }` (30 days from now).

### `POST /v2/transfer`

Announce a transfer. Runs inside one Postgres transaction with a per-key row lock (`SELECT ...
FOR UPDATE`) so the three-tier rate-limit check below is strictly serialized.

**Request:**

```json
{
  "appAttestKeyId": "<Base64, 44 chars>",
  "recipientHash": "<64 lowercase hex chars>",
  "encryptedSender": "<base64 Grumpkin-ECDH ciphertext>",
  "assertion": "<base64 CBOR App Attest assertion>"
}
```

**Flow:**

1. **Zod body validation** (middleware). Malformed body, non-lowercase `recipientHash`,
   wrong-length `appAttestKeyId`, invalid base64, etc. → `400 { error: "Validation failed", ... }`.
2. Parse `X-App-Version` → `400 version_header_missing` on absent / malformed.
3. Compute `clientDataHash_transfer` per Appendix C.2 of the design.

   Steps 4–11 run inside a single Postgres transaction:

4. `SELECT ... FOR UPDATE` on `device_keys_v2` by `(network, appAttestKeyId)`. Missing → `403
   device_not_found`.
5. Liveness: revoked → `403 revoked`; expired → `403 re_attest_required`.
6. Pure App Attest assertion verification (see `src/appAttest/verifyAssertion.ts`). Failure →
   `401 bad_signature`.
7. Version floor check. Below → `426 upgrade_required`.
8. Counter monotonicity: `signCount <= counter_floor` → `401 replay`.
9. Three-tier sliding-window rate limit (per key):
   - 1 per 30 s → `429 rate_limit_30s`
   - 10 per hour → `429 rate_limit_hourly`
   - 50 per day → `429 rate_limit_daily`
10. Insert row into `transfer_events_v2`.
11. Update `counter_floor = signCount`.
12. Commit → `201 { ok: true }`.

### `GET /v2/transfers/:recipientHash`

Unauthenticated receiver polling. Cursor-paginated.

**Query:** `?cursor=<id>` (optional; non-negative integer).

**Response:**

```json
{
  "transfers": [
    { "id": 42, "encryptedSender": "<base64>", "createdAt": 1713000000 }
  ],
  "nextCursor": 42
}
```

**Page size:** hard cap of 100 rows per response, ordered by `id` ascending. Clients that have
more than 100 unread rows should loop using `nextCursor` until the response is shorter than 100
rows (or empty).

The receiver decrypts `encryptedSender` locally with their Grumpkin tagging secret key and calls
`pxe.registerSender(decryptedAddress)`. No `senderHash` in the response — the hint-service model
does not provide server-side authentication of the claimed sender (see Threat model).

### `POST /v2/device/revoke`

Self-revoke. The device signs a REVOKE-specific `clientDataHash` with its own attested key;
there is no account-level revocation from another device. Semantically idempotent server-side
via `COALESCE(revoked_at, NOW())` — a literal request replay returns `401 replay` (treat as
soft-success client-side), but a fresh-assertion re-revoke returns `200`.

**Revoke deliberately diverges from the generic precedence order** — it is permissive toward
already-revoked and expired devices (a re-revoke is expected to succeed). Specifically, revoke
does **NOT** emit `403 revoked` or `403 re_attest_required`; the only `403` it returns is
`device_not_found`.

**Request:**

```json
{
  "appAttestKeyId": "<Base64, 44 chars>",
  "assertion": "<base64 CBOR App Attest assertion>"
}
```

`clientDataHash_revoke = SHA256("OBSIDION_SENDER_DISCOVERY_V2:REVOKE:" ‖ network ‖ ":" ‖
appVersion ‖ ":" ‖ appAttestKeyId)`.

**Flow:**

1. **Zod body validation** (middleware) → `400` on malformed.
2. Parse `X-App-Version` → `400 version_header_missing` on absent / malformed.
3. Compute `clientDataHash_revoke`.

   Steps 4–8 run inside a single Postgres transaction:

4. `SELECT ... FOR UPDATE` on device row. Missing → `403 device_not_found`. **Does not check
   revoked_at or expires_at here** — re-revoking an expired or already-revoked device is
   allowed.
5. App Attest assertion verification. Failure → `401 bad_signature`.
6. Version floor check. Below → `426 upgrade_required`.
7. Counter monotonicity. `signCount <= counter_floor` → `401 replay` (a literal request retry
   hits this; clients should treat it as soft-success because the earlier revoke already
   persisted).
8. `UPDATE revoked_at = COALESCE(revoked_at, NOW()), counter_floor = signCount`. Commit → `200
   { ok: true }`.

## Error precedence

This ordering applies to `/v2/register` and `/v2/transfer` when multiple gates would trigger on
a single request. `/v2/device/revoke` deliberately deviates — see below.

1. `400 Validation failed` — Zod middleware, before the handler runs. Malformed body, wrong
   field types, non-canonical `appAttestKeyId` or `recipientHash`, invalid base64.
2. `400 version_header_missing` — `X-App-Version` absent or malformed.
3. `403 device_not_found` — no row in `device_keys_v2` (register only reaches this via the
   idempotent-path lookup; transfer reaches it when the caller isn't enrolled).
4. `403 revoked` — device row has `revoked_at`. Applies to transfer; register emits the same
   error with code `revoked` at step 3 of its flow instead.
5. `403 re_attest_required` — device row has `expires_at < now()`. Applies to transfer only;
   register's idempotent path also surfaces expiry issues but via the 409 path.
6. `401 bad_signature` — App Attest verification failed (also catches tampered
   `X-App-Version`, since it's inside the signed preimage).
7. `426 upgrade_required` — only reachable after signature verifies, so the version is
   authenticated.
8. `401 replay` — `signCount <= counter_floor`.
9. `429 rate_limit_*` — sliding-window cap hit (transfer only).

**`/v2/device/revoke` carve-outs:** the revoke endpoint is designed to be permissive so users
can cleanly revoke a device that is already expired or already revoked. Specifically, revoke
does **NOT** return `403 revoked` or `403 re_attest_required` at all. A re-revoke with a fresh
assertion returns `200`. A literal request replay (same assertion bytes) returns `401 replay`
at step 7, which the client should treat as soft-success. Revoke does still emit `403
device_not_found`, `400` validation errors, `401 bad_signature`, and `426 upgrade_required` in
the usual order.

## Database schema

Two tables under the v2 model (see `src/db/migrations/003_app_attest_only.sql`).

### `device_keys_v2`

| column               | type         | notes                                                      |
| -------------------- | ------------ | ---------------------------------------------------------- |
| id                   | serial PK    |                                                            |
| network              | varchar(10)  | `sandbox` / `testnet` / `mainnet`                          |
| app_attest_key_id    | text         | Apple's 44-char base64 key ID                              |
| attested_public_key  | bytea        | 65-byte uncompressed P-256, extracted from leaf cert       |
| attestation_object   | bytea        | Full CBOR attestation (~5 KB). Retained for audit + §11.1 retrofit path if we ever ship recipient-side verification |
| environment          | varchar(16)  | `'prod'` or `'sandbox'`                                    |
| counter_floor        | bigint       | Last-seen App Attest `signCount`                           |
| attested_at          | timestamptz  |                                                            |
| expires_at           | timestamptz  | `attested_at + 30 days`                                    |
| revoked_at           | timestamptz  | null unless revoked                                        |

Constraints: `UNIQUE (network, app_attest_key_id)`. Partial index
`idx_device_keys_v2_expiry` on `expires_at WHERE revoked_at IS NULL`.

### `transfer_events_v2`

| column              | type        | notes                                                  |
| ------------------- | ----------- | ------------------------------------------------------ |
| id                  | serial PK   |                                                        |
| network             | varchar(10) |                                                        |
| app_attest_key_id   | text        | FK → `device_keys_v2 (network, app_attest_key_id)`     |
| recipient_hash      | varchar(64) | domain-separated SHA-256, lowercase hex                |
| encrypted_sender    | text        | base64 Grumpkin-ECDH ciphertext                        |
| assertion           | text        | base64 CBOR assertion. Retained for retrofit (§11.1)   |
| counter             | bigint      | Apple App Attest `signCount`                           |
| created_at          | timestamptz |                                                        |

Constraints: `UNIQUE (network, app_attest_key_id, counter)`. Indexes on `(network,
recipient_hash, id)` for polling and on `(network, app_attest_key_id, created_at)` for the
rate-limit query.

Rows older than 30 days are GC'd by a server-side `setInterval` in `app.ts`.

### v1 tables

`transfer_events` and `device_keys` remain during rollout and are served by the legacy `/register`
and `/transfer` handlers. A follow-up migration will drop them after v1 traffic stops.

## Authentication model

| Layer | When | Proves |
| ----- | ---- | ------ |
| App Attest attestation | Registration (once per install, once per 30-day rotation) | Key was generated inside iOS Secure Enclave on a genuine device running our App-Store-signed binary. |
| App Attest assertion | Every authenticated request | Request came from the same device holding the attested key; monotonic counter prevents replay. |
| Version binding in `clientDataHash` | Every authenticated request | Header-tampering attacker cannot bypass `MIN_APP_VERSION` floor (version is cryptographically included in every signed preimage). |
| Per-IP rate limit (express-rate-limit) | Register + transfer + poll only (see table below). Not applied to `/v2/device/revoke` — revocation is expected to be rare enough that the per-IP middleware on the other routes is sufficient outer defense. | Outer defense against flooding, pre-auth. |
| Per-key rate limit | Transfer only, inside the transaction. | 1/30s, 10/hr, 50/day per `appAttestKeyId`, strictly serialized via `SELECT FOR UPDATE`. |

**Concrete per-IP caps** (from the route handlers in `src/routes/v2/`):

| Endpoint | Window | Max |
| -------- | ------ | --- |
| `POST /v2/register` | 15 min | 10 |
| `POST /v2/transfer` | 15 min | 50 |
| `GET /v2/transfers/:recipientHash` | 1 min | 30 |
| `POST /v2/device/revoke` | — | no per-IP limit |

**App Attest authenticates request origin, not sender identity.** The client code is trusted to
encrypt the correct (own) sender address into `encryptedSender` — the server has no way to
verify this, and a modified / jailbroken client could encrypt any address. App Attest prevents
unmodified binaries from that specific bug by design, not by math.

## Privacy — what's leaked, what's not

**Not leaked:**

- Raw sender addresses (never sent to server, never stored).
- Sender identity as any form of server-side identifier. The server sees `appAttestKeyId` which
  is an opaque per-install token with no binding to any account or address.
- Cross-service correlation via sender — previous `senderHash` attack surface is fully removed.

**Leaked / accepted residual risks:**

- `recipientHash` is brute-forceable by anyone with a candidate address list. `GET
  /v2/transfers/:recipientHash` is unauthenticated, so this is a public enumeration, not just
  an operator leak. Fix lives in `ens-gateway` (separate privacy plan).
- Monotonic `counter` in `transfer_events_v2` reveals per-device announcement volume over time.
- `(appAttestKeyId → recipient_hash)` edges reveal which recipients a given install has
  announced to.
- Announcement timing and volume.
- Operator can fabricate rows by `INSERT`ing directly (App Attest is an ingress check only).
  PXE on-chain sync is the integrity oracle — fake rows produce no notes and self-cancel.
- Key-churn evasion of the per-key rate limit: an attacker minting fresh App Attest keys gets
  fresh quota each time. Apple's receipt / fraud-assessment API could detect key farming but
  is not implemented in v1.

## App Attest integration (backend)

Backend constants in `src/appAttest/constants.ts`:

- `TEAM_ID`, `BUNDLE_ID`, `APP_ID`, `RP_ID_HASH`
- `APPLE_APP_ATTEST_ROOT_CA_PEM` — pinned root.
- `AAGUID_PROD` (`"appattest"` + 7 null bytes) and `AAGUID_DEV` (`"appattestdevelop"`).
- Each deployment accepts exactly one environment via `APP_ATTEST_ENV` (defaults to `prod`).
  Sandbox backend must not accept prod attestations or vice versa.

Verification modules:

- `src/appAttest/verifyAttestation.ts` — implements the 12-step attestation flow (Appendix B.3).
- `src/appAttest/verifyAssertion.ts` — pure function, no DB access. Returns `{ valid, counter }`.
- `src/appAttest/clientDataHash.ts` — canonical builders for `register`, `transfer`, `revoke`
  preimages, matching the byte layouts pinned in `test/clientDataHash_vectors.md`.

Canonical `clientDataHash` test vectors live at `test/clientDataHash_vectors.md` — these MUST
match the iOS client's byte output for every network + preimage. `test/generateClientDataHash
Vectors.ts` regenerates them from the reference Node implementation.

## Testing

```shell
pnpm db:up             # Start local Postgres on port 5434
pnpm db:migrate        # Apply all three migrations
pnpm start             # Run service on localhost:5050
pnpm test              # Run Vitest (23 tests, DB required)
pnpm test:watch        # Watch mode
pnpm typecheck         # tsc --noEmit
```

Tests skip gracefully when Postgres is unavailable — no CI noise. The existing integration
suite uses `supertest` and covers v1 endpoints; v2-specific coverage is a follow-up (see
Appendix C.4 of the design for cross-language vector-testing guidance).

## Environment variables

| Variable             | Default                                                        | Description |
| -------------------- | -------------------------------------------------------------- | ----------- |
| `PORT`               | `5050`                                                         | HTTP port. |
| `DATABASE_URL`       | `postgresql://postgres:postgres@localhost:5434/sender_discovery` | Postgres connection. |
| `NETWORK`            | `sandbox`                                                      | L2 network tag. One of `sandbox` / `testnet` / `mainnet`. |
| `APP_ATTEST_ENABLED` | `true`                                                         | Set to `false` only in dev/test; disables attestation crypto verification but keeps the rest of the flow intact. |
| `APP_ATTEST_ENV`     | `prod`                                                         | `prod` or `sandbox`. Which App Attest environment this deployment accepts. Production must not accept `sandbox`. |
| `MIN_APP_VERSION`    | `0.0.0`                                                        | `X-App-Version` floor. On v2 launch, set to the launch version string for a hard cutover. |

## Rollout and migration

v1 endpoints (`/register`, `/transfer`, `GET /transfers/:recipientHash`) stay mounted alongside
the new `/v2/*` endpoints. Rollout phases:

1. **Backend deploy** — v2 live alongside v1.
2. **Mobile ship** with v2 code. Mobile is hardcoded to `/v2/transfers/:recipientHash` via the
   SDK's `SenderDiscoveryService`. First-launch enrollment uses `/v2/register`.
3. **Force-update floor** raised to the v2-capable mobile version.
4. **Monitor v1 traffic.** Once zero for a 30-day cycle, run a follow-up migration that drops
   `transfer_events` and `device_keys`, and remove the v1 handlers.

No data migration between v1 and v2 is required. v1 rows age out after 30 days on their own.

## Design doc

Implementation follows the spec finalised across 10+ review rounds. The full design doc has
been removed now that the implementation matches it, but the commit history (branch `alpha`)
preserves every intermediate version. Notable specifications retained in-code:

- **Canonical clientDataHash byte layouts** — `src/appAttest/clientDataHash.ts` header comment
  plus `test/clientDataHash_vectors.md`.
- **App Attest verification algorithm** — step-by-step comments in
  `src/appAttest/verifyAttestation.ts`.
- **§4.2 transaction flow** — inline commentary in `src/routes/v2/transfer.ts`.
- **Error precedence** — "Error precedence" section above.
- **Threat model** — "Privacy" section above.
