# @obsidion/ohttp

The Oblivious HTTP codec (RFC 9458) and the known-length Binary HTTP codec (RFC 9292) that the wallet client and our OHTTP gateway share. It holds no network code: a caller fetches the key config, posts the encapsulated bytes to a relay, and maps the decoded messages to and from `fetch`.

It is a leaf beside the layering chain because the gateway is a backend service and cannot take `front-core`, and `core` stays dependency-free. Its only runtime dependency is `@hpke/core`.

## Rules

- **One HPKE suite.** DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-128-GCM. The client refuses a key config without it, and the gateway refuses a request for any other suite.
- **A bad key list is refused whole.** `parseKeyConfigs` refuses an `application/ohttp-keys` list with any encoding error, a P-256 public key that is not a curve point, or two configs with the same key id and KEM, because clients that recover different parts of a bad list can be told apart. It drops configs whose KEM is not registered, since their framing is still sound.
- **Each request has one response.** `encapsulateRequest` returns the request bytes and the function that opens its response; `decapsulateRequest` returns the request and the function that seals its response, which refuses a second call with `response.alreadySealed`.
- **Padding is the caller's choice.** `encodeRequest` and `encodeResponse` pad with zeros to the smallest bucket that fits, else to the next multiple of the largest bucket. `DEFAULT_PADDING_BUCKETS` are the powers of four from 1 KiB to 4 MiB: the overhead stays under 4x with seven sizes, and measured node traffic peaks near 136 KB per request and 396 KB per response. Pass `[]` to turn padding off.
- **Known length only.** The decoders refuse indeterminate-length messages and drop informational (1xx) responses.
- **Stricter than RFC 9292.** We control both ends, so both directions refuse more than the RFC does: field names must be lowercase, every pseudo-field is refused, field values follow RFC 9110 §5.5 (no control character but an inner HTAB, no leading or trailing whitespace), and request control data follows RFC 9113 §8.3.1 (the method is a token, the scheme is `https` or `http`, the authority has no userinfo, CTL or space, and the path starts with `/` and has no fragment, or is `*` for OPTIONS).
- **No 100-continue.** RFC 9458 §5.1 forbids a 100-continue expectation, so `encodeRequest` and `decodeRequest` refuse an `expect: 100-continue` header.
- **Gateway keys are a pair.** `GatewayKey` holds the whole key pair, so HPKE does not derive the public key on each request. The private key cannot be exported.
- **Duplicate keys are refused.** `parseKeyConfigs`, `serializeKeyConfigs` and `decapsulateRequest` refuse two keys with the same key id and KEM.
- **The lockfile pins the crypto.** `@hpke/core` is pinned at 1.9.0, but its cryptography is in `@hpke/common`, which it takes as `^1.10.0`. Only `pnpm-lock.yaml` pins that version.

## Tests

`test/rfc9458.test.ts` replays RFC 9458 Appendix A byte for byte: the key config, both binary messages, the encapsulated request (with the appendix's ephemeral key) and the encapsulated response (with its response nonce). The appendix uses X25519, which the public API refuses, so that test runs the internal entry points with an X25519 KEM and the appendix's fixed randomness. `test/ohttp.test.ts` checks P-256 key derivation against RFC 9180 A.3.1. `test/bhttp.test.ts` also checks the RFC 9292 known-length examples.
