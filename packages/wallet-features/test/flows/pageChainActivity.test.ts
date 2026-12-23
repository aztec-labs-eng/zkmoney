/**
 * The bridge chains' activity reads over real HTTP on loopback: a chain that rate limits or hangs
 * never holds back the address check. The main page-chain suite stubs `fetch`, so these sit apart.
 */
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { memoryStore, queries } from "@obsidion/front-core/headless"
import { otherChainActivities, type PageReadsConfig } from "../../src/flows/pageChain"
import { selectAddressFactsRead, verdictFromFacts } from "../../src/addressFacts"

const testQuery = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })
const address = (byte: string) => `0x${byte.repeat(20)}` as const

describe("otherChainActivities", () => {
  type Rpc = { id: number; method: string }
  const servers: Server[] = []
  afterEach(() => servers.splice(0).forEach((server) => server.close()))

  /** A loopback RPC per path: `ok` answers a sent transaction, `limited` 429s, `hang` never answers. */
  const rpc = async () => {
    const server = createServer((req, res) => {
      let body = ""
      req.on("data", (chunk) => (body += chunk))
      req.on("end", () => {
        if (req.url === "/hang") return
        if (req.url === "/limited") return res.writeHead(429).end("Too Many Requests")
        const calls = JSON.parse(body) as Rpc[]
        const answer = (call: Rpc) => ({
          jsonrpc: "2.0",
          id: call.id,
          result: call.method === "eth_getTransactionCount" ? "0x2" : "0x0",
        })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(Array.isArray(calls) ? calls.map(answer) : answer(calls)))
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }
  const chain = (chainId: number, rpcUrl: string) => ({
    chainId,
    name: `Chain ${chainId}`,
    etaMinutes: 2,
    rpcUrl,
    in: [],
  })
  const read = async (paths: [number, string][]) => {
    const origin = await rpc()
    const chains = paths.map(([id, path]) => chain(id, origin + path))
    const config = { features: { across: { chains } } } as unknown as PageReadsConfig
    const started = Date.now()
    const value = await otherChainActivities(testQuery(), config, { timeoutMs: 300 })(
      address("dd"),
    ).read()
    return { value, ms: Date.now() - started }
  }
  const facts = (value: readonly { chainId: number; active?: boolean }[]) =>
    selectAddressFactsRead(
      address("dd"),
      { status: "answered", value: { code: false, nonce: 0, balance: 0n } },
      { status: "answered", value },
      { status: "ready", value: null, refreshing: false },
      { records: [], hydrated: true },
      { records: [], loaded: true, failed: false },
      { read: true, addresses: [] },
    )

  it("reads a rate-limited or hanging chain as no answer within the timeout, keeping the others", async () => {
    const { value, ms } = await read([
      [8453, "/ok"],
      [42161, "/limited"],
      [10, "/hang"],
    ])
    expect(value).toEqual([
      { chainId: 8453, active: true },
      { chainId: 42161, active: undefined },
      { chainId: 10, active: undefined },
    ])
    expect(ms).toBeLessThan(2_000)
    const result = facts(value)
    expect(result.kind === "read" && verdictFromFacts(result.facts)).toBe("history")
  })

  it("leaves the address check fresh when every other chain fails", async () => {
    const { value } = await read([
      [42161, "/limited"],
      [10, "/hang"],
    ])
    const result = facts(value)
    expect(result.kind).toBe("read")
    expect(result.kind === "read" && verdictFromFacts(result.facts)).toBe("fresh")
  })
})
