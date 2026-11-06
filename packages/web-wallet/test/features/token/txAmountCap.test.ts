// @vitest-environment node
/** The portal's per-operation cap: read with retries, kept per portal, read again after a failure. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, PublicClient } from "viem"
import { readyValue } from "@obsidion/front-core"
import { createPageChain } from "../../../src/app/pageChain"
import { defaultConfig } from "../../support/page"

const txAmountCap = (
  reads: ReturnType<typeof createPageChain>,
  client: PublicClient,
  portal: Address,
) => readyValue(reads.txAmountCap(portal, client))

let next = 1
const portal = (): Address => `0x${(next++).toString(16).padStart(40, "a")}`

/** A client whose `TX_AMOUNT_CAP()` reads answer in turn; the last answer repeats. */
function client(...answers: (bigint | Error)[]) {
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
    expect(functionName).toBe("TX_AMOUNT_CAP")
    const answer = answers.length > 1 ? answers.shift()! : answers[0]
    if (answer instanceof Error) throw answer
    return answer
  })
  return { client: { readContract } as unknown as PublicClient, readContract }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("txAmountCap", () => {
  it("retries a failed read twice before it answers", async () => {
    const { client: c, readContract } = client(new Error("rpc"), new Error("rpc"), 5n)
    const cap = txAmountCap(createPageChain(defaultConfig), c, portal())
    await vi.runAllTimersAsync()
    await expect(cap).resolves.toBe(5n)
    expect(readContract).toHaveBeenCalledTimes(3)
  })

  it("reads a portal once, whatever its case", async () => {
    const { client: c, readContract } = client(7n)
    const reads = createPageChain(defaultConfig)
    const at = portal()
    await expect(txAmountCap(reads, c, at)).resolves.toBe(7n)
    await expect(txAmountCap(reads, c, at.toUpperCase() as Address)).resolves.toBe(7n)
    expect(readContract).toHaveBeenCalledOnce()
  })

  it("rejects after the third failure and reads again on the next demand", async () => {
    const failure = new Error("rpc")
    const { client: c, readContract } = client(failure, failure, failure, 9n)
    const reads = createPageChain(defaultConfig)
    const at = portal()
    const cap = txAmountCap(reads, c, at)
    const settled = expect(cap).rejects.toBe(failure)
    await vi.runAllTimersAsync()
    await settled
    await expect(txAmountCap(reads, c, at)).resolves.toBe(9n)
    expect(readContract).toHaveBeenCalledTimes(4)
  })
})
