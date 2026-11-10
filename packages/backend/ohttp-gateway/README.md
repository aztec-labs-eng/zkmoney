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
| `PORT` | Default 5080 |

Each target:

```json
{
  "name": "node",
  "origin": "https://aztec-node.example",
  "upstream": { "env": "NODE_UPSTREAM_URL" },
  "routes": [{ "method": "POST", "path": "/" }],
  "headers": { "x-api-key": { "env": "AZTEC_NODE_API_KEY" } },
  "maxRequestBytes": 262144,
  "maxResponseBytes": 4194304,
  "timeoutMs": 30000,
  "concurrency": 256,
  "ratePerMinute": 60000
}
```

- `origin` is what the wallet names; the request's scheme and authority must equal it. `upstream` is where the gateway sends it, and may hold a key in its path (Alchemy). It defaults to `origin`. A `{ "env": NAME }` value is read from the environment at boot, so `TARGETS` holds no secret.
- `routes[].path` is a regular expression the whole path, query included, must match.
- The upstream URL is `upstream` and the path joined as text, never URL-resolved; a path of `/` is `upstream` itself.
- `ratePerMinute` is per task and optional.

## Rules

- **Refusals after opening are sealed.** RFC 9458 §5.2: once the request opens, every error is an encapsulated response, so the relay cannot tell a refusal from an answer. An origin, method or path outside the allow-list is a sealed 403, content over the target's cap 413, a full target 503 (`retry-after: 1`), a rate past `ratePerMinute` 429, a timeout 504, and any other upstream failure, a redirect or a response over the cap 502. These carry no body and no upstream detail.
- **Refusals before opening are not.** An unknown key id or suite is a 400 `application/problem+json` of type `ohttp-key` (RFC 9458 §5.3), another undecryptable body a bare 400, a body over every target's cap 413, another media type 415.
- **Client fields.** The gateway drops connection and hop-by-hop fields, `host`, `content-length`, `cookie`, `forwarded`, `via`, `x-forwarded-*`, `x-real-ip`, `origin`, `referer` and `accept-encoding`, and replaces any field the target injects.
- **Response fields.** Only `content-type`, `retry-after` and `x-aztec-*` reach the client. The rest fingerprints the target and costs bytes in every response. Responses are padded to the codec's buckets.
- **No replay cache.** The gateway keeps no `enc` cache. Node reads and `sendTx` are safe to replay; account-service POSTs are not yet idempotent.
- **Logs.** One line per request: target name, a closed outcome, the status the client sees, the codec's error code, encapsulated sizes and latency, timestamped to the minute. Never a body, path, method, JSON-RPC id, key id, origin or error message.
