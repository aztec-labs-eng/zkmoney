# @obsidion/ohttp

The Oblivious HTTP codec (RFC 9458) and the known-length Binary HTTP codec (RFC 9292) that the wallet client and our OHTTP gateway share. It holds no network code: a caller fetches the key config, posts the encapsulated bytes to a relay, and maps the decoded messages to and from `fetch`.

It is a leaf beside the layering chain because the gateway is a backend service and cannot take `front-core`, and `core` stays dependency-free. Its only runtime dependency is `@hpke/core`.

## Rules

- **One HPKE suite.** DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-128-GCM. The client refuses a key config without it, and the gateway refuses a request for any other suite.
- **A bad key list is refused whole.** `parseKeyConfigs` refuses an `application/ohttp-keys` list with any encoding error, a P-256 public key that is not a curve point, or two configs with the same key id and KEM, because clients that recover different parts of a bad list can be told apart. It drops configs whose KEM is not registered, since their framing is still sound. `serializeKeyConfigs` and `decapsulateRequest` also refuse two keys with the same key id and KEM.
- **Each request has one response.** `encapsulateRequest` returns the request bytes and the function that opens its response; `decapsulateRequest` returns the request and the function that seals its response, which refuses a second call with `response.alreadySealed`.
- **Padding is the caller's choice.** `encodeRequest` and `encodeResponse` pad with zeros to `DEFAULT_PADDING_BUCKETS` unless given other buckets; `[]` turns padding off. Sealing adds `ENCAPSULATED_REQUEST_OVERHEAD` or `ENCAPSULATED_RESPONSE_OVERHEAD` bytes, so a size cap is a bucket plus that overhead.
- **Known length only.** The decoders refuse indeterminate-length messages and drop informational (1xx) responses.
- **Stricter than RFC 9292.** We control both ends, so both directions refuse more than the RFC does: field names must be lowercase, every pseudo-field is refused, field values follow RFC 9110 §5.5 (no control character but an inner HTAB, no leading or trailing whitespace), and request control data follows RFC 9113 §8.3.1 (the method is a token, the scheme is `https` or `http`, the authority is a non-empty host with an optional port, without userinfo, CTL or space, and the path starts with a single `/` and has no fragment or `\`, or is `*` for OPTIONS).
- **The authority is the only target.** `encodeRequest` and `decodeRequest` refuse a `host` field, the connection-specific fields of RFC 9113 §8.2.2 (`connection`, `keep-alive`, `proxy-connection`, `transfer-encoding`, `upgrade`, and `te` other than `trailers`), a `content-length` that is not the content's length, and an `expect: 100-continue` header (RFC 9458 §5.1). The encoder never truncates the header section, but the decoder reads a truncated one as empty, as RFC 9458 Appendix A writes it.
- **Gateway keys are a pair.** `GatewayKey` holds the whole key pair, so HPKE does not derive the public key on each request. The private key cannot be exported.
- **The lockfile pins the crypto.** `@hpke/core` is pinned at 1.9.0, but its cryptography is in `@hpke/common`, which it takes as `^1.10.0`. Only `pnpm-lock.yaml` pins that version.

## Tests

`test/rfc9458.test.ts` replays RFC 9458 Appendix A byte for byte: the key config, both binary messages, the encapsulated request (with the appendix's ephemeral key) and the encapsulated response (with its response nonce). The appendix uses X25519, which the public API refuses, so that test runs the internal entry points with an X25519 KEM and the appendix's fixed randomness. `test/ohttp.test.ts` checks P-256 key derivation against RFC 9180 A.3.1. `test/bhttp.test.ts` also checks the RFC 9292 known-length examples; Figure 8 names its host in a `host` field, so it is refused.
