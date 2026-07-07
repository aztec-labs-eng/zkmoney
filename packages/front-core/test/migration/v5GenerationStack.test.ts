import { describe, expect, it } from "vitest"
import { makeV5GenerationStack, registerGenerationStack, getGenerationStack, clearGenerationStacks } from "../../src/index.js"
import { afterEach } from "vitest"

const deps = (calls: unknown[][]) => ({
  async sendToken(recipient: string, amount: string, options: object) {
    calls.push([recipient, amount, options])
    return { txHash: { toString: () => "0xsent" } }
  },
  async getBlockNumber() {
    return 999
  },
})

afterEach(() => clearGenerationStacks())

describe("makeV5GenerationStack (canonical adapter)", () => {
  it("liveSend crosses the DTO boundary and returns the txHash string", async () => {
    const calls: unknown[][] = []
    const stack = makeV5GenerationStack(deps(calls))
    const result = await stack.liveSend!(
      { recipient: "0xabc", amount: "2.5", operationId: "op-9" },
      { isCancelled: () => false },
    )
    expect(result).toEqual({ txHash: "0xsent" })
    expect(calls[0][0]).toBe("0xabc")
    expect(calls[0][1]).toBe("2.5")
  })

  it("answers honestly as the live generation: tip sync, nothing frozen, no exit", async () => {
    const stack = makeV5GenerationStack(deps([]))
    expect(await stack.syncToFreeze()).toBe(999)
    expect(await stack.enumerateFrozenNotes()).toEqual({ noteCount: 0, totalAmount: "0" })
    await expect(
      stack.buildExitProof({} as never),
    ).rejects.toThrow(/canonical generation/)
  })

  it("registers into the factory as the sole v5 branch", async () => {
    registerGenerationStack(5, () => makeV5GenerationStack(deps([])))
    const stack = getGenerationStack(5)
    expect(stack.rollupVersion).toBe(5)
    expect(await stack.enumerateFrozenNotes()).toEqual({ noteCount: 0, totalAmount: "0" })
  })
})
