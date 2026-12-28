// @vitest-environment node
/** The page's chain reads: a failed SIPA terms read retries only while shown; L1 activity. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { QueryEntry } from "../../src/engine/runtime/query"
import { createChainReads, l1AddressActivities } from "../../src/oxide/chainReads"
import { chainCore, chainDeps, chainReadsDeps } from "./chainFactsDeps"

const address = (byte: string) => `0x${byte.repeat(20)}` as const
const PORTAL = address("a1")
const FEE_TOKEN = address("da")
const L1_RPC_URL = "http://l1.test"
const manifest = {
  schemaVersion: "5",
  deployments: [
    {
      label: "v6",
      updatedAt: "2026-10-20T00:00:00Z",
      deployedAt: "2026-10-01T00:00:00Z",
      enclaveUrl: "https://fleet.example/rpc",
      rollupVersion: "1",
      chainId: "11155111",
      forwardingTable: address("fb"),
      feeToken: FEE_TOKEN,
      bridges: [{ token: FEE_TOKEN, portal: PORTAL, l2Token: `0x${"a1".repeat(32)}` }],
    },
  ],
}
const config = {
  oxideProfile: { manifestUrl: "https://oxide.example/page-reads.json", portal: PORTAL },
  network: Network.TESTNET,
}

/** The manifest, and an L1 node that reverts every call. */
const revertingL1 = vi.fn(async (url: string, init?: RequestInit) => {
  if (!url.startsWith(L1_RPC_URL)) return new Response(JSON.stringify(manifest))
  const answer = ({ id }: { id: number }) => ({
    jsonrpc: "2.0",
    id,
    error: { code: 3, message: "execution reverted", data: "0x" },
  })
  const body = JSON.parse(String(init?.body))
  return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const l1Requests = () => revertingL1.mock.calls.filter(([url]) => url.startsWith(L1_RPC_URL)).length

const reads = () => {
  const deps = chainReadsDeps(L1_RPC_URL)
  return createChainReads(config, deps, chainCore(config, deps))
}

/** When each failed load of `entry` lands, while the returned stop is not called. */
const failures = (entry: QueryEntry<unknown>) => {
  const at: number[] = []
  const off = entry.subscribe(() => {
    const s = entry.get()
    if (s.status === "failed" && !s.refreshing) at.push(Date.now())
  })
  return { at, off }
}

describe("createChainReads", () => {
  it("reads a SIPA's failed terms again every 15 s while subscribed, and stops after", async () => {
    vi.useFakeTimers()
    vi.stubGlobal("fetch", revertingL1)
    const terms = reads().sipaPortalTerms({ forwardingTable: address("fb"), intent: 1 }, undefined)
    const failed = failures(terms)
    await vi.waitFor(() => expect(failed.at).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(failed.at).toHaveLength(2))
    failed.off()
    const requests = l1Requests()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(terms.get()).toMatchObject({ status: "failed" })
    expect(l1Requests()).toBe(requests)
  })
})

describe("spotHoldings", () => {
  it("recovers from a failed manifest read once a subscribed spotAssets retries", async () => {
    vi.useFakeTimers()
    let manifestReads = 0
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.startsWith(L1_RPC_URL) && ++manifestReads === 1) throw new TypeError("offline")
      return revertingL1(url, init)
    })
    const { spotHoldings, spotAssets } = reads()
    const failed = failures(spotHoldings)
    const offAssets = spotAssets.subscribe(() => {})
    await vi.waitFor(() => expect(failed.at).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(spotHoldings.get()).toMatchObject({ status: "ready" }))
    expect(manifestReads).toBe(2)
    offAssets()
    failed.off()
  })

  it("reads a failed manifest again on its own backoff, gives up after five failed reads, and reads again on a refresh", async () => {
    vi.useFakeTimers()
    let manifestReads = 0
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.startsWith(L1_RPC_URL)) {
        manifestReads++
        throw new TypeError("offline")
      }
      return revertingL1(url, init)
    })
    const { spotHoldings } = reads()
    const failed = failures(spotHoldings)
    await vi.waitFor(() => expect(failed.at).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 8_000)
    await vi.waitFor(() => expect(spotHoldings.get()).toMatchObject({ gaveUp: true }))
    expect(failed.at).toHaveLength(5)
    const given = manifestReads
    await vi.advanceTimersByTimeAsync(120_000)
    expect(manifestReads).toBe(given)
    spotHoldings.refresh()
    await vi.waitFor(() => expect(failed.at).toHaveLength(6))
    expect(manifestReads).toBeGreaterThan(given)
    expect(spotHoldings.get().gaveUp).toBeUndefined()
    failed.off()
  })
})

describe("l1AddressActivities", () => {
  it("reads the address again on every read", async () => {
    const client = {
      getTransactionCount: vi.fn().mockResolvedValue(0),
      getBalance: vi.fn().mockResolvedValue(0n),
      getCode: vi.fn().mockResolvedValue("0x"),
    }
    const activity = l1AddressActivities(chainDeps().query, () => client)
    expect(await activity(PORTAL).read()).toMatchObject({ code: false, nonce: 0, balance: 0n })
    client.getTransactionCount.mockResolvedValue(3)
    expect((await activity(PORTAL).read()).nonce).toBe(3)
  })

  const delegation = `0xef0100${"63".repeat(20)}`
  it.each([
    ["no code", "0x", { code: false, delegated: false }],
    ["an EIP-7702 delegation", delegation, { code: true, delegated: true }],
    ["a contract", "0x6000", { code: true, delegated: false }],
    ["longer code with the prefix", `${delegation}00`, { code: true, delegated: false }],
  ])("tells a delegated EOA from a contract: %s", async (_, code, expected) => {
    const client = {
      getTransactionCount: vi.fn().mockResolvedValue(1),
      getBalance: vi.fn().mockResolvedValue(0n),
      getCode: vi.fn().mockResolvedValue(code),
    }
    const activity = l1AddressActivities(chainDeps().query, () => client)
    expect(await activity(PORTAL).read()).toMatchObject(expected)
  })
})
