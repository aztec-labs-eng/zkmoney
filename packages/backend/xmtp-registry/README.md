# xmtp-registry

Backend registry mapping an Aztec-tag hash to the user's XMTP identity
(`xmtpAddress`, `xmtpInboxId?`). Consumed by the mobile app during tag
registration (write) and during a tag-to-tag send (read, to resolve the
recipient's inbox before issuing the XMTP DM).

Replaces the fund-announcement path of `sender-discovery` for the XMTP
integration. See `docs/brainstorms/2026-04-20-xmtp-messaging-requirements.md`
and `docs/plans/2026-04-20-002-feat-xmtp-messaging-plan.md`.

## Endpoints

### `POST /register`

Register or refresh a tag → XMTP mapping. Rate-limited. Authenticated via
Apple App Attest.

Request body:

```json
{
  "tagHash": "64-char hex (SHA256 of 'OBSIDION_XMTP_REGISTRY_V1:' + normalizedTag)",
  "xmtpAddress": "0x... (42-char EVM address)",
  "xmtpInboxId": "optional hex string (2-128 chars)",
  "attestation": "base64 App Attest blob",
  "keyId": "App Attest key identifier"
}
```

The server derives the App Attest challenge deterministically from the
request body as:

```
SHA256("OBSIDION_XMTP_REGISTRY_V1:REGISTER:" + tagHash + ":" + xmtpAddress + ":" + (xmtpInboxId ?? ""))
```

Outcomes:

| Status | Meaning                                                               |
| ------ | --------------------------------------------------------------------- |
| `201`  | Fresh registration                                                    |
| `200`  | Updated (same App Attest key re-registering the same tag)             |
| `409`  | `TAG_OWNED_ELSEWHERE` — tag is bound to a different App Attest key    |
| `409`  | `ATTEST_KEY_ALREADY_BOUND` — attest key is already bound to a different tag |
| `400`  | Validation failed                                                     |
| `401`  | App Attest verification failed                                        |

### `GET /resolve/:tagHash`

Public, rate-limited. Returns the XMTP identity for a given tag hash.

```json
{ "xmtpAddress": "0x...", "xmtpInboxId": "..." | null }
```

`404` if unregistered. Callers must know the plaintext tag to compute the hash.

### `GET /health`

`{ "status": "ok", "service": "xmtp-registry", "network": "sandbox" }`

## Security posture (MVP)

- App Attest proves the registration comes from an unmodified Obsidion iOS build.
- Tag ownership is **not** cryptographically verified at the registry layer.
  The MVP trusts a well-behaved App Attest–bound client to only register tags
  it actually owns; a modified Obsidion app could in theory register false
  mappings. Tag-ownership proofs (Schnorr signature with the tag signing key)
  are a planned follow-up, not a prototype requirement.
- The server never sees the plaintext tag — only its domain-separated SHA256
  hash.

## Environment

| Var                   | Default                                                          | Purpose                                     |
| --------------------- | ---------------------------------------------------------------- | ------------------------------------------- |
| `PORT`                | `5060`                                                           | HTTP port                                   |
| `NETWORK`             | `sandbox`                                                        | Isolates rows per network (dev, testnet, …) |
| `APP_ATTEST_ENABLED`  | `true`                                                           | Set to `false` in local dev / CI test mode  |
| `DATABASE_URL`        | `postgresql://postgres:postgres@localhost:5438/xmtp_registry`    | Postgres connection string                  |

## Local development

> **Pick one mode.** Both workflows bind `localhost:5060`. Running `pnpm dev`
> or `pnpm start` on top of an already-running container produces
> `EADDRINUSE: :::5060`. Use `pnpm docker:down` (or `pnpm db:down`) before
> switching.

### Docker (recommended)

Runs Postgres and the service together with migrations applied automatically
on container start. Exposes the service on `localhost:5060`.

```shell
# From packages/backend/xmtp-registry/
pnpm docker:up         # builds image + starts postgres + service
pnpm docker:logs       # tail service logs
pnpm docker:down       # stop + remove containers

# Or from packages/backend/ (wrapper scripts):
pnpm xmtp-registry:up
pnpm xmtp-registry:logs
pnpm xmtp-registry:down

# Force a rebuild after code changes:
pnpm docker:rebuild
```

On first start you should see migration + boot log lines:

```
Migration 001_create.sql applied successfully
All migrations complete
XMTP Registry running on port 5060 (network: sandbox, App Attest: disabled)
```

### Without Docker (Postgres via compose, service via tsx)

```shell
pnpm db:up        # start just the Postgres container on port 5438
pnpm db:migrate   # apply migrations against localhost:5438
pnpm dev          # tsx watch app.ts — talks to localhost:5438
```

## Tests

```shell
pnpm test
```

Vitest boots an ephemeral Postgres (Docker, port 5440) via `test/globalSetup.ts`
and tears it down on exit. Tests run with `APP_ATTEST_ENABLED=false`.

## Conventions mirrored from `sender-discovery`

- Factory-style `createApp(config)` export
- Drizzle schema + raw SQL migrations under `src/db/migrations/`
- `validateRequest(schema, "body"|"params")` Zod middleware
- `AppAttestVerifier` copied verbatim (Apple Root CA, OID extension parser)
- Ephemeral Postgres for tests via `execSync("docker run")`
