// @vitest-environment node
/** The portal's per-operation cap: kept per portal, retried on a backoff while read, read again after a failure. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { toHex, type Address } from "viem"
import { Network } from "@obsidion/core/constants"
import {
  createChainFacts,
  type ChainFacts,
  type ChainFactsConfig,
} from "../../src/oxide/chainFacts"
import { chainDeps } from "./chainFactsDeps"

const config: ChainFactsConfig = {
  oxideProfile: {
    manifestUrl: "https://oxide.example/manifest.json",
    portal: `0x${"a1".repeat(20)}`,
  },
  network: Network.TESTNET,
}

const txAmountCap = (reads: ChainFacts, portal: Address) => reads.txAmountCap(portal).read()

let next = 1
const portal = (): Address => `0x${(next++).toString(16).padStart(40, "a")}`

/** The L1 node: its `eth_call`s answer in turn, and the last answer repeats. */
function node(...answers: (bigint | Error)[]) {
  const calls = vi.fn()
  const answer = ({ id, method }: { id: number; method: string }) => {
    expect(method).toBe("eth_call")
    calls()
    const next = answers.length > 1 ? answers.shift()! : answers[0]
    return next instanceof Error
      ? { jsonrpc: "2.0", id, error: { code: 3, message: next.message, data: "0x" } }
      : { jsonrpc: "2.0", id, result: toHex(next, { size: 32 }) }
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(init.body as string)
      return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
    }),
  )
  return { calls }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("txAmountCap", () => {
  it("retries a failed read on its backoff while a view reads it, until it answers", async () => {
    const { calls } = node(new Error("rpc"), new Error("rpc"), 5n)
    const cap = createChainFacts(config, chainDeps()).txAmountCap(portal())
    const start = Date.now()
    const off = cap.subscribe(() => {})
    await vi.runAllTimersAsync()
    expect(cap.get()).toMatchObject({ status: "ready", value: 5n })
    expect(calls).toHaveBeenCalledTimes(3)
    // The backoff waited 1 s, then 2 s.
    expect(Date.now() - start).toBeGreaterThanOrEqual(3_000)
    off()
  })

  it("reads a portal once, whatever its case", async () => {
    const { calls } = node(7n)
    const reads = createChainFacts(config, chainDeps())
    const at = portal()
    const read = txAmountCap(reads, at)
    await vi.runAllTimersAsync()
    await expect(read).resolves.toBe(7n)
    await expect(txAmountCap(reads, at.toUpperCase() as Address)).resolves.toBe(7n)
    expect(calls).toHaveBeenCalledOnce()
  })

  it("rejects a read on its first failure and reads again on the next read", async () => {
    const { calls } = node(new Error("rpc"), 9n)
    const reads = createChainFacts(config, chainDeps())
    const at = portal()
    const cap = txAmountCap(reads, at)
    const settled = expect(cap).rejects.toThrow("rpc")
    await vi.runAllTimersAsync()
    await settled
    const again = txAmountCap(reads, at)
    await vi.runAllTimersAsync()
    await expect(again).resolves.toBe(9n)
    expect(calls).toHaveBeenCalledTimes(2)
  })
})
