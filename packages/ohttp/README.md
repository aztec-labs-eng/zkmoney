# @obsidion/ohttp

The Oblivious HTTP codec (RFC 9458) and the known-length Binary HTTP codec (RFC 9292) that the wallet client and our OHTTP gateway share. It holds no network code: a caller fetches the key config, posts the encapsulated bytes to a relay, and maps the decoded messages to and from `fetch`.

It is a leaf beside the layering chain because the gateway is a backend service and cannot take `front-core`, and `core` stays dependency-free. Its only runtime dependency is `@hpke/core`.

## Rules

- **One HPKE suite.** DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-128-GCM. The client refuses a key config without it, and the gateway refuses a request for any other suite.
- **A bad key list is refused whole.** `parseKeyConfigs` refuses an `application/ohttp-keys` list with any encoding error, because clients that recover different parts of a bad list can be told apart. It drops configs whose KEM is not registered, since their framing is still sound.
- **Each request has one response.** `encapsulateRequest` returns the request bytes and the function that opens its response; `decapsulateRequest` returns the request and the function that seals its response.
- **Padding is the caller's choice.** `encodeRequest` and `encodeResponse` pad with zeros to the smallest bucket that fits, else to the next multiple of the largest bucket. `DEFAULT_PADDING_BUCKETS` are provisional until the spike measures real message sizes. Pass `[]` to turn padding off.
- **Known length only.** The decoders refuse indeterminate-length messages and drop informational (1xx) responses.

## Tests

`test/rfc9458.test.ts` replays RFC 9458 Appendix A byte for byte: the key config, both binary messages, the encapsulated request (with the appendix's ephemeral key) and the encapsulated response (with its response nonce). The appendix uses X25519, which the public API refuses, so that test runs the internal entry points with an X25519 KEM. `test/bhttp.test.ts` also checks the RFC 9292 known-length examples.
