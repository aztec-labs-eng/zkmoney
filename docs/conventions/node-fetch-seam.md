---
title: The node client's fetch seam
---

# The node client's fetch seam

`createNode` (`packages/sdk/src/node/createNode.ts`) takes a `fetchImpl`, which the wallet sets to its OHTTP fetch. With one, its `jsonRpcFetch` adapter is the stdlib client's `fetch` option: it POSTs the JSON-RPC body through `fetchImpl`, parses the answer and maps the status. That restates `defaultFetch` from `@aztec-labs/foundation` (`dest/json-rpc/client/fetch.js`), so it is an exception to the rule against copying `@aztec/*` logic.

## Why it exists

`defaultFetch` 6.0.0 calls the global `fetch` and takes no other. `createAztecNodeClient` passes `options.fetchOptions` through `makeFetch` into `defaultFetch`'s `JsonRpcFetchConfig`, which holds only `credentials`. The wallet must send every default-node request through the OHTTP relay and never through the global fetch, and replacing the global is not an option, because other clients on the page must stay on it. The only seam is the client's whole `fetch` option, so the adapter repeats `defaultFetch`'s request shape and its status and JSON handling.

Fixing upstream first is impractical now: it needs a new `@aztec-labs/foundation` release and a repin of the Aztec SDK, whose version mirrors the vendored Oxide pin, so the repin waits for an Aztec release that Oxide also takes.

## How it differs

- A throw from `fetchImpl` passes through as itself, so a wallet error code (`ohttp.*`) stays in the cause chain that `toFailure` walks. `defaultFetch` wraps a fetch failure in a new `Error` with only its text.
- Its error messages name the host and status. `defaultFetch` uses `statusText` for a non-JSON error body, which the OHTTP response does not carry.
- It sends no `credentials`, as the wallet never sets them.

## Parity test

`packages/sdk/test/node/defaultFetchParity.test.ts` drives the node client over `defaultFetch` (with a stubbed global fetch) and over `createNode`'s adapter with the same answers: an ok JSON-RPC answer, an ok body that is not JSON, a 502 that is not JSON, a 403 and a 500 JSON error, and a network error. It fails when the two send a different URL, method, header list, credentials mode or body, when they resolve to different values, or when the caller's error differs in its class, its JSON-RPC code, or whether the fetch's error is a `NoRetryError`. Error messages are not compared, as they differ by design.

## Removal

Upstream gap: `JsonRpcFetchConfig` has no `fetch` field. The fix is an optional `fetch` in it that `defaultFetch` itself calls in place of the global. The wallet then keeps passing the client's `fetch` option as `defaultFetch` with that config, so stdlib's mapping applies and nothing retries in the fetch. Passing it through `fetchOptions` instead would put it under `makeFetch`'s three retries. The upstream PR is drafted but not yet opened. Owner: the wallet team. When a pinned Aztec release has the field, repin, make that change, and delete `jsonRpcFetch`, its parity test and this page.
