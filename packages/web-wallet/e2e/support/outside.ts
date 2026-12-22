import type { BrowserContext, Route } from "@playwright/test"
import { CRS_URL, fulfillLocalCrs } from "./localCrs"

export const ETHERFI_MAINNET_RPC = "http://etherfi-mainnet.e2e.invalid"
export const ETHERFI_OPTIMISM_RPC = "http://etherfi-optimism.e2e.invalid"

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
}

type Answer = (route: Route) => Promise<void>

const unavailable: Answer = (route) => route.fulfill({ status: 503, headers: CORS })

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
  [CRS_URL, fulfillLocalCrs],
  [/^https:\/\/[^/]+\.xmtp\.network(:\d+)?\//, unavailable],
  [/^https:\/\/(api\.web3modal\.org|pulse\.walletconnect\.org)\//, unavailable],
  [new RegExp(`^${ETHERFI_MAINNET_RPC}/`), falseReads(1)],
  [new RegExp(`^${ETHERFI_OPTIMISM_RPC}/`), falseReads(10)],
  [/^http:\/\/analytics\.e2e\.invalid\//, (route) => route.fulfill({ status: 204, headers: CORS })],
]

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.e2e\.invalid)$/

let unlisted: string[] = []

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

export function takeUnlistedRequests(): string[] {
  const taken = unlisted
  unlisted = []
  return taken
}
