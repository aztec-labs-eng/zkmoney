---
title: Paylink Storage
---
# Paylink Storage

The **storage service** is the "store & share" step of the paylink lifecycle: a store for the
AES-encrypted link payload. The sender uploads an opaque ciphertext blob keyed by a hash; the
claimer fetches it back by that hash and decrypts it locally. The server never sees the AES key and
never learns anything about the contents.

For the link format and the client-side crypto see [`paylinks.md` §5](paylinks.md#5-link--storage); for the
contracts the decrypted payload points at see [`paylink-contracts.md`](paylink-contracts.md).

> Source of truth: the deployed **staging** service — the Lambda handlers
> `packages/backend/paylinkStorage/src/lambda/{store,get}.ts`, the shared Zod schema
> `src/validation/schemas.ts`, and the infrastructure in `iac/envs/staging/main.tf`. Consumed by the
> SDK client `packages/sdk/src/services/paylink/PaylinkStorageClient.ts`.


# Abstract

We can use a URL shortening technique, where the link is: `claim.zk.money/<hash_of_encrypted_note_data>#<aes_key>`

Our server would return the `<encrypted_note_data>` which could be verified by the client/browser (i.e. `H(<encrypted_note_data>)` must equal `<hash_of_encrypted_note_data>` meaning we can't tamper with the response)
`<encrypted_note_data>` would then be decrypted client-side using `<aes_key>` in the hash fragment part of the URL (never sent to our server)

The `<hash_of_encrypted_note_data>` could be safely truncated to ~112 bits, and the `<aes_key>` would be 128 bits. With base58 encoding, this means a payment link would look like this when shared:

`claim.zk.money/TqJhPA29zWKU5CDBdjp#XrhnQzugz7vXaLC5v3ybAd`

(Currently the SDK encodes both `<hash_of_encrypted_note_data>` and `<aes_key>` for the URL with **base64url** (URL-safe base64, padding stripped — `PaylinkService.generatePaymentLink`), but consider using base58 instead.)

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

The service only ever moves the ciphertext between the two ends. The funds, the identity commitment,
and the escrow address all live **inside** the encrypted payload.

## 2. Trust model

The server is untrusted:

- **It stores an opaque blob under a client-supplied key.** It does not recompute or verify that
  `hash == truncatedSHA256(encryptedData)` — it stores exactly what it is given.
- **It never sees the AES key.** The key rides in the URL **fragment** (`#…`), which browsers never
  transmit; only the sender and claimer ever hold it.
- **Integrity is enforced on the client.** On retrieval the SDK / app recomputes the truncated
  SHA-256 over the returned ciphertext and compares it to the hash from the URL path
  (`PaylinkService.parsePaylinkUrl`). A tampered or swapped blob fails that check, and a wrong blob
  fails AES decryption anyway.

What a malicious or compromised server **can** do: withhold a blob (denial of service), or observe
metadata — which hashes exist, request timing, client IPs. What it **cannot** do: read the payload
(no key), or forge a substitute blob that passes the client's hash check (a second-preimage on the
stored hash). The hash is truncated to 112 bits to keep URLs short.

## 3. Data model

Each paylink is one DynamoDB item:

```
{ hash, encryptedData, timestamp, ttl }
```

- **`hash`** — the partition key: SHA-256 of the ciphertext truncated to 14 bytes / 112 bits,
  hex-encoded → exactly **28 lowercase hex characters**. Computed **client-side**
  (`PaylinkService.generatePaymentLink`); the server treats it as an opaque key
  (hash-as-bearer-token, by design).
- **`encryptedData`** — base64: a 16-byte IV followed by the ciphertext.
- **`timestamp`** — write time (unix seconds).
- **`ttl`** — `timestamp + PAYLINK_TTL_DAYS·86400`; DynamoDB native TTL (see §5).

One DynamoDB table per deployment (`<name_prefix>-paylinks`); items are keyed solely by `hash`.

## 4. HTTP API

| Method + path         | Body / params             | Success                            |
| --------------------- | ------------------------- | ---------------------------------- |
| `POST /paylink/store` | `{ hash, encryptedData }` | `200 { ok: true }`                 |
| `GET /paylink/:hash`  | `hash` path param         | `200 { encryptedData, timestamp }` |

**Validation** (`src/validation/schemas.ts`):

- `hash` — string, exactly 28 chars, `^[0-9a-f]+$` (case-insensitive, normalised to lowercase).
- `encryptedData` — base64 (`^[A-Za-z0-9+/]*={0,2}$`), length a multiple of 4, decodes to **≥ 17
  bytes** (16-byte IV + ≥ 1 byte ciphertext), **≤ 1 MB**.
- Invalid input → `400 { error: <first issue> }`.

**Errors:** missing item → `404 { error: "not found" }`; the `GET` path also re-checks `ttl` at read
time and returns `404` for an expired-but-not-yet-evicted item (DynamoDB TTL eviction lags by up to
~48 h). Internal failures → `500`.

## 5. Deployment & infrastructure

The staging service runs entirely on managed AWS, defined in `iac/envs/staging/main.tf` (modules
under `iac/modules/`):

- **Region: `eu-west-2` (London).** Staging is locked to it (`iac/envs/staging/variables.tf`).
  `us-east-1` appears only for the CloudFront ACM certificate and the CloudFront-scoped WAF, which
  AWS requires there — _not_ for the Lambdas, table, or API. (The `us-east-1` fallback in the Lambda
  source is dead code; `AWS_REGION` is always set.)
- **Two Lambdas** — `paylink-get` and `paylink-store`, split so IAM scopes each to the one DynamoDB
  action it needs (cap blast radius on `PutItem` floods).
- **Expiry** — 30-day DynamoDB TTL (`PAYLINK_TTL_DAYS`), re-checked at read time.
- **Rate limiting** — enforced in front of the Lambdas (which have none), in two layers:
  - AWS **WAF** at the CloudFront edge: a per-IP rate-based rule of **5000 req / 5 min per IP** (a
    web ACL shared with the ENS gateway, so the figure is tuned for CCIP-Read traffic, not paylinks
    specifically).
  - **API Gateway** stage throttling: **100 req/s steady, 200 burst** — total throughput across all
    callers, _not_ per-IP.

## 6. Configuration

| Env                   | Purpose                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| `AWS_REGION`          | Set by the runtime to the deploy region (`eu-west-2`).                     |
| `PAYLINK_TABLE`       | DynamoDB table name (**required**).                                        |
| `PAYLINK_TTL_DAYS`    | Item TTL in days (default `30`).                                           |
| `PAYLINK_STORAGE_URL` | Base URL the SDK client targets. Defaults to `https://registry.obsidion.xyz/paylink` (`@obsidion/core` constant); the deployed staging endpoint is the CloudFront alias `paylink.<suffix>`. |

## 7. SDK client

`PaylinkStorageClient` is the only consumer the wallet uses:

- `storePaylink(hash, encryptedData)` — `POST /paylink/store`; throws on non-2xx (ignores the
  response body).
- `fetchPaylink(hash)` — `GET /paylink/:hash`; returns `encryptedData` (destructures it, ignoring
  the sibling `timestamp`).
- `setBaseUrl(url)` / `getBaseUrl()` — switch environments (defaults to `PAYLINK_STORAGE_URL`).

> Layering note: `PaylinkStorageClient` is a pure HTTP client and logically belongs in
> `@obsidion/front-core`; it currently lives in `@obsidion/sdk` alongside its callers (a tracked
> follow-up — see the root `CLAUDE.md` "Pending follow-ups").

## 8. Known gaps

- **No authentication** — anyone who can reach the service can store or fetch blobs; hash-as-bearer,
  to decrpyt the information they need knowledge of the encrpytion key in in the hash fragment of
  the url.

## 9. Key files

| Area               | Path                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------- |
| Lambda handlers    | `packages/backend/paylinkStorage/src/lambda/{store,get}.ts`                             |
| Validation schemas | `packages/backend/paylinkStorage/src/validation/schemas.ts`                             |
| Infrastructure     | `iac/envs/staging/main.tf` (`paylink_table`, `paylink_{get,store}`, API GW, CloudFront) |
| Infra modules      | `iac/modules/{lambda-function,dynamodb-kv-table,waf-managed,cloudfront-origin}`         |
| SDK client         | `packages/sdk/src/services/paylink/PaylinkStorageClient.ts`                             |
