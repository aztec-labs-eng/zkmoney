# ohttp-gateway

The Oblivious HTTP gateway (RFC 9458) the wallet reaches through a third-party relay. It opens each request with `@obsidion/ohttp`, sends it to an allow-listed target with the API keys the bundle does not carry, and seals the answer. The relay sees the client's address but no plaintext; the gateway sees the plaintext but not the address. Runbook: [`iac/docs/services.md`](../../../iac/docs/services.md#ohttp-gateway).

| Route | Purpose |
| --- | --- |
| `POST /gateway`, `POST /.well-known/ohttp-gateway` | One `message/ohttp-req` in, one `message/ohttp-res` out. Relays that follow RFC 9540 post to the second path |
| `GET /ohttp-keys` | The `application/ohttp-keys` list: the next key first during a rotation |
| `GET /health` | 200 |

## Configuration

| Variable | Meaning |
| --- | --- |
| `KEY_SEED` | 32 bytes of hex. The key id is derived from the seed, so a seed keeps its id when it is promoted from `KEY_SEED_NEXT` |
| `KEY_SEED_NEXT` | Optional, during a rotation only. Both keys open requests |
| `TARGETS` | JSON array of targets, below |
| `MEMORY_BUDGET_BYTES` | Request and response bytes the task may hold. Default 256 MiB; the tier sets half the task's memory |
| `MAX_IN_FLIGHT` | Requests in flight across targets. Default 256 |
| `MAX_CONNECTIONS` | Open client connections. Default 1024 |
| `PORT` | Default 5080 |

[`targets.example.json`](./targets.example.json) is the reference `TARGETS`: the routes the wallet calls, with placeholder origins and no secret. A target:

- `origin` is what the wallet names; the request's scheme and authority must equal it. `upstream` is where the gateway sends it, and may hold a key in its path (Alchemy). It defaults to `origin`. A `{ "env": NAME }` value is read from the environment at boot, so `TARGETS` holds no secret.
- `routes[].path` is a regular expression, anchored at both ends, that the whole path and query must match. A route with `"enabled": false` is listed but refused: the account-service POSTs stay so until they are safe to replay.
- `requestHeaders` names the client fields passed upstream besides `content-type` and `accept`. Every other client field is dropped. `headers` are injected, replacing the client's.
- `timeoutMs` is at most 45 000, below CloudFront's 60 s origin read timeout, so a slow target gets a sealed 504.
- `ratePerMinute` is per task and optional.
- Boot fails unless every target's `concurrency` × padded `maxResponseBytes` × 4 (the copies a response holds while it is sealed) fits in `MEMORY_BUDGET_BYTES` with room for one request of the largest size. Pick caps just under a padding bucket: the cost counts the padded size.

## Rules

- **Paths are canonical or refused.** A dot or empty segment, a `;` or `%3B` in the path (servers that strip path parameters read `..;` as `..`), an escaped `/`, `\`, `%`, NUL, control or unreserved character, or any character URL parsing would rewrite is a sealed 403 before any route is tried. The upstream URL is `upstream` and the path joined as text, and the gateway checks that URL parsing keeps it, so the upstream receives exactly the path the route matched, under `upstream`'s own path.
- **Refusals after opening are sealed.** RFC 9458 §5.2: once the request opens, every error is an encapsulated response, so the relay cannot tell a refusal from an answer. An origin, method or path outside the allow-list is a sealed 403, content over the target's cap 413, a full target 503 (`retry-after: 1`), a rate past `ratePerMinute` 429, a timeout 504, and any other upstream failure, a redirect or a response over the cap 502. These carry no body and no upstream detail. The relay can still tell a fast refusal from a forwarded request by its timing.
- **Refusals before opening are not.** Before reading a byte, a body without `content-length` is a 411, one over every target's cap a 413, and one that does not fit the in-flight budget a 503 (`retry-after: 1`). An unknown key id or suite is a 400 `application/problem+json` of type `ohttp-key` (RFC 9458 §5.3), another undecryptable body a bare 400, another media type 415.
- **Response fields.** Only `content-type`, `retry-after` and `x-aztec-*` reach the client. The rest fingerprints the target and costs bytes in every response. Responses are padded to the codec's buckets.
- **No replay cache.** The gateway keeps no `enc` cache. Node reads and `sendTx` are safe to replay; the account-service POSTs are not yet, so `TARGETS` keeps them disabled.
- **Logs.** No line per request. Each minute, one line per target that had traffic, written at a random time within the next minute: request count, counts per status class and per outcome, request and response byte totals rounded up to a power of two, and p50 and p95 latency as histogram bucket bounds. Never a body, path, method, JSON-RPC id, key id, origin, error message or one request's time, size or latency. A minute with a single request still names its target.
