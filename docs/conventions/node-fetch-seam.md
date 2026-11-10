---
title: The node client's fetch seam
---

# The node client's fetch seam

`createNode` (`packages/sdk/src/node/createNode.ts`) takes a `fetchImpl`, which the wallet sets to its OHTTP fetch. With one, its `jsonRpcFetch` adapter is the stdlib client's `fetch` option: it POSTs the JSON-RPC body through `fetchImpl`, parses the answer and maps the status. That restates `defaultFetch` from `@aztec-labs/foundation` (`dest/json-rpc/client/fetch.js`), so it is an exception to the rule against copying `@aztec/*` logic.

## Why it exists

`defaultFetch` 6.0.0 calls the global `fetch` and takes no other. `createAztecNodeClient` passes `options.fetchOptions` through `makeFetch` into `defaultFetch`'s `JsonRpcFetchConfig`, which holds only `credentials`. The wallet must send every default-node request through the OHTTP relay and never through the global fetch, and replacing the global is not an option, because other clients on the page must stay on it. The only seam is the client's whole `fetch` option, so the adapter repeats `defaultFetch`'s request shape and its status and JSON handling.

## How it differs

- A throw from `fetchImpl` passes through as itself, so a wallet error code (`ohttp.*`) stays in the cause chain that `toFailure` walks. `defaultFetch` wraps a fetch failure in a new `Error` with only its text.
- Its error messages name the host and status. `defaultFetch` uses `statusText` for a non-JSON error body, which the OHTTP response does not carry.
- It sends no `credentials`, as the wallet never sets them.

## Parity test

`packages/sdk/test/node/defaultFetchParity.test.ts` drives the node client over `defaultFetch` (with a stubbed global fetch) and over `createNode`'s adapter with the same answers: an ok JSON-RPC answer, an ok body that is not JSON, a 502 that is not JSON, a 403 and a 500 JSON error, and a network error. It fails when the two send different requests, or when one resolves where the other throws.

## Removal

Upstream gap: `JsonRpcFetchConfig` has no `fetch` field. The fix is an optional `fetch` in it that `defaultFetch` calls in place of the global, so the wallet can pass `createAztecNodeClient(url, { fetchOptions: { fetch } })` and keep stdlib's own mapping and retries. The upstream PR is drafted but not yet opened. Owner: the wallet team. When a pinned Aztec release has the field, repin, pass the fetch through `fetchOptions`, and delete `jsonRpcFetch`, its parity test and this page.
