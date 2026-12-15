// @vitest-environment node
/** The page's donation total: each recipient's tally outlives a poll, so a poll reads only new blocks. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import { SETTLED_BLOCKS } from "@obsidion/sdk"
import { createPageReads } from "@obsidion/wallet-features/flows/pageChain"
import type { WebWalletConfig } from "../../src/config/env"
import { DEMO_OXIDE_DEPLOYMENT, DEMO_OXIDE_TUPLE } from "../../src/dev/demoFixtures"
import { testPageChain } from "../support/pageChain"
import { testChain, testQuery } from "../support/query"

const DEPLOYED = 1_000n
const SEAL = "0x12f61AB980C463C3eCf53fAD0611eA385d15B866"
const config = {
  oxideProfile: {
    manifestUrl: "https://oxide.example/donation.json",
    portal: DEMO_OXIDE_TUPLE.portal,
  },
  network: Network.TESTNET,
  l1RpcUrl: "http://l1.test",
  features: {},
} as unknown as WebWalletConfig

/** An L1 at `head` with no logs, counting its `eth_getLogs` calls. */
function countingL1(head: bigint) {
  const l1 = { head, getLogs: 0 }
  const answer = ({ id, method }: { id: number; method: string }) => {
    if (method === "eth_getLogs") l1.getLogs++
    const result = method === "eth_blockNumber" ? `0x${l1.head.toString(16)}` : []
    return { jsonrpc: "2.0", id, result }
  }
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).startsWith(config.l1RpcUrl)) return new Response("", { status: 404 })
    const body = JSON.parse(init.body as string)
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  })
  return l1
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("the page's donation total", () => {
  it("reads the deployment once, then only the blocks settled since the last poll", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const l1 = countingL1(DEPLOYED + 25_000n + SETTLED_BLOCKS)
    const tuple = { ...DEMO_OXIDE_TUPLE, deployedAtBlock: String(DEPLOYED) }
    const chain = testPageChain(config, testChain(), { tuple, deployment: DEMO_OXIDE_DEPLOYMENT })
    const reads = createPageReads({ config, chain }, testQuery(), {
      bridgeOut: chain.bridgeOut,
      now: Date.now,
    })
    const poll = async () => {
      const before = l1.getLogs
      vi.setSystemTime(Date.now() + 30_001)
      expect(await reads.donationTotal(SEAL).read()).toEqual({ total: 0n, count: 0 })
      return l1.getLogs - before
    }
    // Three 10,000-block windows, a Transfer read and a release read in each.
    expect(await poll()).toBe(6)
    l1.head += 3n
    expect(await poll()).toBe(2)
    expect(await poll()).toBe(0)
  })
})
