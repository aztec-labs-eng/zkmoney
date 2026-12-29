// @vitest-environment node
/** The page's executor reads: immutables, read once per address. */
import { describe, expect, it, vi } from "vitest"
import type { Address, PublicClient } from "viem"
import { withdrawalReads } from "../../../src/engine/withdrawals/executorReads"
import { createPace } from "@obsidion/core/cadence"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"

const testQuery = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })

const readsOver = (readContract: ReturnType<typeof vi.fn>) =>
  withdrawalReads(() => ({ readContract } as unknown as PublicClient), testQuery())

describe("withdrawalReads", () => {
  it("reads an executor's portal once, and again after a failed read", async () => {
    const EXECUTOR = `0x${"44".repeat(20)}` as Address
    const PORTAL = `0x${"55".repeat(20)}` as Address
    const down = new Error("rpc down")
    const readContract = vi.fn()
    readContract.mockRejectedValueOnce(down).mockResolvedValue(PORTAL)
    const { executorPortalAt } = readsOver(readContract)
    await expect(executorPortalAt(EXECUTOR).read()).rejects.toBe(down)
    expect(await executorPortalAt(EXECUTOR).read()).toBe(PORTAL)
    expect(await executorPortalAt(EXECUTOR.toLowerCase() as Address).read()).toBe(PORTAL)
    expect(readContract).toHaveBeenCalledTimes(2)
  })
})
