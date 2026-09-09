# due-sink

Catches DUE's signed webhook so a Chrome extension can read it.

DUE posts a `transfer.status_changed` event to a URL and signs the body with Ed25519. The extension
has no URL, and DUE's events API keeps `eventData` but not the raw body or the signature — so a
delivery nobody caught is gone, and with it the bytes the payout proof is over. This catches
deliveries and serves them back.

It stores the request body and `X-Webhook-Signature` verbatim and does nothing else. No signature
check, no JSON parse, no key. The bytes it stores are the bytes the proof is over, so re-serialising
them would break the thing it exists to carry. A served blob is untrusted:
`packages/mail-extension/src/pay/dueWebhook.ts` re-verifies Ed25519 against DUE's registered key
before reading one byte of it.

Local only. It is a demo fixture behind a tunnel, not a service.

## Run it

```shell
cd packages/backend
npx tsx due-sink/sink.ts          # http://localhost:8099, or DUE_SINK_PORT
```

Routes:

| Route                          | What it does                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| `POST /webhooks/due`           | Stores one delivery. Always 200, because DUE retries anything else with a fresh signature. |
| `GET /deliveries/<transferId>` | Every stored delivery whose bytes contain that id, newest first.                           |
| `GET /deliveries`              | All of them.                                                                               |
| `GET /health`                  | `{"ok":true}`                                                                              |

A transfer id is matched as a literal substring, which is the one lookup that needs no parser.

## Behind a tunnel

DUE needs a public URL. Anything that forwards to 8099 works:

```shell
cloudflared tunnel --url http://localhost:8099
# or: ngrok http 8099
```

Register the tunnel's URL plus the path as a webhook endpoint in the DUE dashboard, subscribed to
`transfer.status_changed`:

```
https://<tunnel-host>/webhooks/due
```

DUE issues a **public key per endpoint**. Copy the PEM it shows at registration into the extension's
`DUE_PUBLIC_KEY_PEM` — a key from another endpoint verifies nothing, which
`dueDeliveredWebhook.test.ts` pins with a second live endpoint's key.

Check it end to end by creating a transfer and watching a delivery land:

```shell
curl -s http://localhost:8099/deliveries/tf_2hIcKk6RZ2npo2 | head -c 400
```

## What it does not do

Nothing survives a restart; the store is in memory and capped at 500 deliveries. Retries are kept as
separate deliveries rather than deduplicated, which is correct: DUE refreshes `attemptedAt` and
re-signs, so a retry is its own signed statement and its own provable body.

A `status` of `expired` emits no webhook at all, so a transfer that times out leaves nothing here.
That is DUE's behaviour, not the sink's.
