/**
 * What a page gets from every host beyond the test world and the wallet's own origin, so no test depends on the
 * internet. Each entry names who asks and why its answer will do. A request to a host not listed here is refused,
 * and fails the test that made it with the URL named: add the host here, with an answer, rather than let a test
 * reach the network. (CI runs each test with only loopback, so an unlisted host would fail there anyway, without
 * saying why.)
 */
import type { BrowserContext, Route } from "@playwright/test"
import { CRS_URL, fulfillLocalCrs } from "./localCrs"

/** The ether.fi check's RPCs in an E2E build (e2e-harness/src/build-env.ts names them). */
export const ETHERFI_MAINNET_RPC = "http://etherfi-mainnet.e2e.invalid"
export const ETHERFI_OPTIMISM_RPC = "http://etherfi-optimism.e2e.invalid"

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
}

type Answer = (route: Route) => Promise<void>

/** A service that is down: an HTTP error, which the page handles without a failed request in the log. */
const unavailable: Answer = (route) => route.fulfill({ status: 503, headers: CORS })

/** A JSON-RPC node of chain `chainId` on which every contract reads false. */
const falseReads =
  (chainId: number): Answer =>
  async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS })
    const body = route.request().postDataJSON() as
      | { id: number; method: string }
      | { id: number; method: string }[]
    const reply = ({ id, method }: { id: number; method: string }) =>
      method === "eth_call"
        ? { jsonrpc: "2.0", id, result: `0x${"00".repeat(32)}` }
        : method === "eth_chainId"
        ? { jsonrpc: "2.0", id, result: `0x${chainId.toString(16)}` }
        : { jsonrpc: "2.0", id, error: { code: -32601, message: `${method} is not served in E2E` } }
    await route.fulfill({
      status: 200,
      headers: CORS,
      json: Array.isArray(body) ? body.map(reply) : reply(body),
    })
  }

const OUTSIDE: readonly (readonly [RegExp, Answer])[] = [
  // bb.js's proving CRS (the golden ticket's prover): the points bb on node reads, from the local cache.
  [CRS_URL, fulfillLocalCrs],
  // XMTP's dev network, which the sandbox profile names. No spec exchanges messages, and the wallet runs without it.
  [/^https:\/\/[^/]+\.xmtp\.network(:\d+)?\//, unavailable],
  // RainbowKit's WalletConnect remote configuration and telemetry. The injected L1 wallet needs neither.
  [/^https:\/\/(api\.web3modal\.org|pulse\.walletconnect\.org)\//, unavailable],
  // The ether.fi address check reads two factories: neither knows any address a spec withdraws to.
  [new RegExp(`^${ETHERFI_MAINNET_RPC}/`), falseReads(1)],
  [new RegExp(`^${ETHERFI_OPTIMISM_RPC}/`), falseReads(10)],
  // The telemetry ingest (VITE_ZKMONEY_API_URL). A spec that reads the events routes them on its page instead.
  [/^http:\/\/analytics\.e2e\.invalid\//, (route) => route.fulfill({ status: 204, headers: CORS })],
]

/** The test world's placeholders and the wallet's own origin, which test.ts routes. */
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.e2e\.invalid)$/

/** The unlisted outside URLs requested since the last `takeUnlistedRequests`. */
let unlisted: string[] = []

/** Answers every outside request `context`'s pages make. Route after the world, so these answers win. */
export async function routeOutside(context: BrowserContext): Promise<void> {
  await context.route(
    (url) => OUTSIDE.some(([pattern]) => pattern.test(url.href)) || !LOCAL.test(url.hostname),
    async (route) => {
      const url = route.request().url()
      const listed = OUTSIDE.find(([pattern]) => pattern.test(url))
      if (listed) return listed[1](route)
      unlisted.push(url)
      await route.abort("blockedbyclient")
    },
  )
}

/** The unlisted outside URLs requested since the last call, emptying the list. */
export function takeUnlistedRequests(): string[] {
  const taken = unlisted
  unlisted = []
  return taken
}
