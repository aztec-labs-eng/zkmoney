import { afterEach, describe, expect, it } from "vitest"
import type { ExitBundleResult } from "@obsidion/core/types"
import {
  clearGenerationStacks,
  getGenerationStack,
  makeV4GenerationStack,
  registerGenerationStack,
  type V4StackDeps,
} from "../../src/index.js"

const validResult: ExitBundleResult = {
  protocolVersion: 1,
  type: "exit-result",
  amount: "500000",
  proof: "0xabcdef",
  nullifiers: [`0x${"11".repeat(32)}`],
  teeSignature: "0xdeadbeef",
  provingMs: 1234,
}

const baseDeps = (over: Partial<V4StackDeps> = {}): V4StackDeps => ({
  async getBlockNumber() {
    return 4242
  },
  async enumerateFrozenNotes() {
    return { noteCount: 2, totalAmount: "500000" }
  },
  async buildExitProof() {
    return validResult
  },
  ...over,
})

afterEach(() => clearGenerationStacks())

describe("makeV4GenerationStack (frozen adapter)", () => {
  it("syncToFreeze reads the tip and syncs the store to it", async () => {
    const synced: number[] = []
    const stack = makeV4GenerationStack(baseDeps({ syncToBlock: async (b) => void synced.push(b) }))
    expect(await stack.syncToFreeze()).toBe(4242)
    expect(synced).toEqual([4242])
  })

  it("enumerateFrozenNotes and buildExitProof delegate to the injected deps", async () => {
    const stack = makeV4GenerationStack(baseDeps())
    expect(await stack.enumerateFrozenNotes()).toEqual({ noteCount: 2, totalAmount: "500000" })
    expect(await stack.buildExitProof({} as never)).toEqual(validResult)
  })

  it("defaults rollupVersion to 4 and omits liveSend when no send dep is given", () => {
    const stack = makeV4GenerationStack(baseDeps())
    expect(stack.rollupVersion).toBe(4)
    expect(stack.liveSend).toBeUndefined()
  })

  it("exposes liveSend only when pre-cutover send dep is present", async () => {
    const calls: unknown[][] = []
    const stack = makeV4GenerationStack(
      baseDeps({
        async sendToken(recipient, amount, options) {
          calls.push([recipient, amount, options])
          return { txHash: { toString: () => "0xv4sent" } }
        },
      }),
    )
    const result = await stack.liveSend!({ recipient: "0xabc", amount: "1.0" })
    expect(result).toEqual({ txHash: "0xv4sent" })
    expect(calls[0][0]).toBe("0xabc")
  })

  it("through the factory: a valid exit result passes the fail-closed wrap", async () => {
    registerGenerationStack(4, () => makeV4GenerationStack(baseDeps()))
    const stack = getGenerationStack(4)
    expect(stack.rollupVersion).toBe(4)
    expect(await stack.buildExitProof({} as never)).toMatchObject({ type: "exit-result", amount: "500000" })
  })

  it("through the factory: a malformed exit result is rejected fail-closed", async () => {
    registerGenerationStack(4, () =>
      makeV4GenerationStack(
        baseDeps({
          // proof is not 0x-hex → codec rejects, wrap surfaces the opaque error.
          async buildExitProof() {
            return { ...validResult, proof: "not-hex" } as ExitBundleResult
          },
        }),
      ),
    )
    const stack = getGenerationStack(4)
    await expect(stack.buildExitProof({} as never)).rejects.toThrow()
  })
})
