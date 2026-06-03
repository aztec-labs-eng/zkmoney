# Paylink Storage Service

The **storage service** is the "store & share" step of the paylink lifecycle: a
deliberately dumb, **untrusted** key-value store for the AES-encrypted link
payload. The sender uploads an opaque ciphertext blob keyed by a hash; the
claimer fetches it back by that hash and decrypts it locally. The server never
sees the AES key and never learns anything about the contents.

For the link format and the client-side crypto see [`paylinks.md`](paylinks.md)
§5; for the contracts the decrypted payload points at see
[`paylink-contracts.md`](paylink-contracts.md).

> Source of truth: `packages/backend/paylinkStorage/*` (Express tier + AWS Lambda
> tier, sharing `src/validation/schemas.ts`) and the SDK client
> `packages/sdk/src/services/paylink/PaylinkStorageClient.ts`. Mirrors the
> "Paylink Server" notes in the ZKPassport Notion workspace.

## 1. Where it sits

```mermaid
sequenceDiagram
  participant S as Sender app
  participant Svc as Paylink Storage
  participant R as Claimer app

  S->>S: AES-128-CBC encrypt payload, hash = truncated SHA-256 of ciphertext
  S->>Svc: POST /paylink/store hash, encryptedData
  Note over S,R: Sender shares URL claim.zk.money/hash#aesKey, key only in the fragment
  R->>Svc: GET /paylink/hash
  Svc-->>R: encryptedData
  R->>R: recompute hash and compare, then AES-decrypt with the fragment key
```

The service only ever moves the ciphertext between the two ends. The funds, the
identity commitment, and the escrow address all live **inside** the encrypted
payload — never in the clear on the server.

## 2. Trust model

This is the important part: **the server is untrusted infrastructure.**

- **It stores an opaque blob under a client-supplied key.** Neither tier
  recomputes or verifies that `hash == truncatedSHA256(encryptedData)` — it
  stores exactly what it is given.
- **It never sees the AES key.** The key rides in the URL **fragment** (`#…`),
  which browsers never transmit; only the sender and claimer ever hold it.
- **Integrity is enforced on the client.** On retrieval the SDK / app recomputes
  the truncated SHA-256 over the returned ciphertext and compares it to the hash
  from the URL path (`PaylinkService.parsePaylinkUrl`). A tampered or swapped
  blob fails that check, and a wrong blob fails AES decryption anyway.

What a malicious or compromised server **can** do: withhold a blob (denial of
service), or observe metadata — which hashes exist, request timing, client IPs.
What it **cannot** do: read the payload (no key), or forge a substitute blob that
passes the client's hash check (a second-preimage on the stored hash). The hash
is truncated to 112 bits to keep URLs short; that is ample for second-preimage
resistance on a specific blob.

## 3. Data model

Each entry is just:

```ts
{ encryptedData: string /* base64: 16-byte IV ++ ciphertext */, timestamp: number }
```

keyed by the **hash**: SHA-256 of the ciphertext truncated to 14 bytes / 112
bits, hex-encoded → exactly **28 lowercase hex characters**. The hash is computed
**client-side** (`PaylinkService.generatePaymentLink`); the server treats it as
an opaque key.

Storage is **scoped per network** (`NETWORK` env, default `sandbox`) so sandbox /
testnet / mainnet blobs never collide — on the dev tier via a per-network data
directory, on the staging tier via a per-tier DynamoDB table.

## 4. HTTP API

| Method + path          | Body / params              | Success                          |
| ---------------------- | -------------------------- | -------------------------------- |
| `POST /paylink/store`  | `{ hash, encryptedData }`  | `200` (see tier note for shape)  |
| `GET  /paylink/:hash`  | `hash` path param          | `200 { encryptedData, … }`       |
| `GET  /health`         | —                          | `200 { ok, service, network }` (dev) |

**Validation** (`src/validation/schemas.ts`, shared by both tiers):

- `hash` — string, exactly 28 chars, `^[0-9a-f]+$` (case-insensitive, normalised
  to lowercase).
- `encryptedData` — base64 (`^[A-Za-z0-9+/]*={0,2}$`), length a multiple of 4,
  decodes to **≥ 17 bytes** (16-byte IV + ≥ 1 byte ciphertext), **≤ 1 MB**.
- Invalid input → `400` (dev: `{ error: "Validation failed", details: [...] }`;
  staging: `{ error: <first issue> }`).

**Rate limiting** is tier-specific, and the per-IP limits diverge sharply:

- **dev** — `express-rate-limit`, 100 requests / 15 min per IP (in-process).
- **staging** — the Lambdas themselves have none; it is enforced in front of
  them in two layers. AWS **WAF** at the CloudFront edge applies a per-IP
  rate-based rule of **5000 req / 5 min per IP** (a web ACL shared with the ENS
  gateway, so the number is tuned for CCIP-Read traffic), and **API Gateway**
  stage throttling caps total throughput at **100 req/s steady, 200 burst**
  (API-wide, *not* per-IP). Both are defined in `iac/`
  (`modules/waf-managed`, `envs/staging/main.tf`).

## 5. Two tiers (mind the drift)

The service ships **two parallel implementations** that share only the Zod
schema. The README calls this out as a drift risk — any change to paylink
semantics must land in both.

| Aspect        | Dev tier                                   | Staging tier                                   |
| ------------- | ------------------------------------------ | ---------------------------------------------- |
| Source        | `app.ts` + `src/routes/paylink.ts`         | `src/lambda/{store,get}.ts`                     |
| Runtime       | Express container                          | CloudFront → API Gateway (HTTP API v2) → 2 Lambdas |
| Storage       | `src/paylinkStore.ts` → `data/<network>/paylinks.json` | DynamoDB (per-tier table)           |
| Expiry        | **none** — blobs persist indefinitely      | **30-day TTL** (`PAYLINK_TTL_DAYS`), re-checked at read |
| `store` reply | `{ success, hash, message }`               | `{ ok: true }`                                 |
| `get` reply   | `{ success, encryptedData }`               | `{ encryptedData, timestamp }`                 |
| Not found     | `404 { error, message }`                   | `404 { error: "not found" }`                   |
| Rate limit    | `express-rate-limit`, 100 req / 15 min per IP | WAF 5000 req / 5 min per IP + API Gateway 100 req/s, 200 burst |

> The dev store keeps a `timestamp` but never expires entries (the
> `cleanupOldPaylinks` helper the README mentions is **not implemented** in
> `paylinkStore.ts`). Only the DynamoDB tier garbage-collects, via the item
> `ttl`. The dev store is explicitly an MVP ("simple MVP before we commit to a
> DB").

The drift is currently **benign for the SDK client** only by luck: `fetchPaylink`
destructures `{ encryptedData }` (so the extra `timestamp` / `success` fields are
ignored) and `storePaylink` ignores the store-response body entirely (it only
checks `response.ok`). Any client that read `success` or relied on a specific
shape would break across tiers. There is no shared `IPaylinkStore` interface and
no parity test.

## 6. Configuration & running

```sh
cd packages/backend/paylinkStorage && pnpm start   # tsx app.ts, port 5020
```

| Env                  | Tier    | Purpose                                            |
| -------------------- | ------- | -------------------------------------------------- |
| `PORT`               | dev     | Server port (default `5020`, from `SERVICE_PORTS`).|
| `NETWORK`            | dev     | Storage namespace (default `sandbox`).             |
| `PAYLINK_STORAGE_URL`| client  | Base URL the SDK client targets.                   |
| `AWS_REGION`         | staging | DynamoDB region (default `us-east-1`).             |
| `PAYLINK_TABLE`      | staging | DynamoDB table name (**required**).                |
| `PAYLINK_TTL_DAYS`   | staging | Item TTL in days (default `30`).                   |

CORS is permissive (`origin: true`, credentials, plus
`Access-Control-Allow-Private-Network`) so the mobile app and local web tools can
reach a dev instance.

## 7. SDK client

`PaylinkStorageClient` is the only consumer the wallet uses:

- `storePaylink(hash, encryptedData)` — `POST /paylink/store`; throws on non-2xx.
- `fetchPaylink(hash)` — `GET /paylink/:hash`; returns `encryptedData`.
- `setBaseUrl(url)` / `getBaseUrl()` — switch environments (defaults to
  `PAYLINK_STORAGE_URL`).

> Layering note: `PaylinkStorageClient` is a pure HTTP client and logically
> belongs in `@obsidion/front-core`; it currently lives in `@obsidion/sdk`
> alongside its callers (a tracked follow-up — see the root `CLAUDE.md`
> "Pending follow-ups").

## 8. Known gaps

- **No production DB unification** — dev is JSON-on-disk, staging is DynamoDB; no
  shared store interface and no parity test (drift risk, §5).
- **No TTL on the dev tier** — entries accumulate; only DynamoDB expires them.
- **No authentication** — anyone who can reach the service can store or fetch
  blobs; abuse is bounded only by rate limiting and the 1 MB cap. This is
  acceptable because the data is opaque and integrity is client-enforced (§2).

## 9. Key files

| Area                 | Path                                                                |
| -------------------- | ------------------------------------------------------------------- |
| Express app          | `packages/backend/paylinkStorage/app.ts`                            |
| Routes               | `packages/backend/paylinkStorage/src/routes/paylink.ts`             |
| Dev store            | `packages/backend/paylinkStorage/src/paylinkStore.ts`               |
| Lambda handlers      | `packages/backend/paylinkStorage/src/lambda/{store,get}.ts`         |
| Validation schemas   | `packages/backend/paylinkStorage/src/validation/schemas.ts`         |
| Validation middleware| `packages/backend/paylinkStorage/src/middleware/validation.ts`      |
| SDK client           | `packages/sdk/src/services/paylink/PaylinkStorageClient.ts`         |
