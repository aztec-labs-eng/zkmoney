// @vitest-environment node
/** The page's reads of retired executors: immutables, read once per address. */
import { describe, expect, it, vi } from "vitest"
import { getAddress, type Address, type PublicClient } from "viem"
import { withdrawalReads } from "../../../src/engine/withdrawals/executorReads"
import { createPace } from "@obsidion/core/cadence"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"

const testQuery = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })

const readsOver = (readContract: ReturnType<typeof vi.fn>) =>
  withdrawalReads(() => ({ readContract } as unknown as PublicClient), testQuery())

describe("withdrawalReads", () => {
  it("reads a retired executor once, whatever its address's case, and again after a failed read", async () => {
    const EXECUTOR = getAddress(`0x${"4e".repeat(20)}`)
    const PORTAL = getAddress(`0x${"5e".repeat(20)}`)
    const down = new Error("rpc down")
    let failing = true
    const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
      if (failing) throw down
      return functionName === "PORTAL" ? PORTAL : 25_000n
    })
    const { retiredExecutorAt } = readsOver(readContract)
    await expect(retiredExecutorAt(EXECUTOR).read()).rejects.toBe(down)
    failing = false
    const read = await retiredExecutorAt(EXECUTOR).read()
    expect(read).toEqual({ address: EXECUTOR, portal: PORTAL, fee: 25_000n })
    const reads = readContract.mock.calls.length
    expect(await retiredExecutorAt(EXECUTOR.toLowerCase() as Address).read()).toBe(read)
    expect(readContract).toHaveBeenCalledTimes(reads)
  })
})
