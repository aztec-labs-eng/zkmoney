import { describe, expect, it } from "vitest"
import { makeMobileV4StackDeps, type MobileV4Prover } from "@/migration/v4StackDeps"
import type { ExitBundleRequest } from "@obsidion/core/types"

const REQUEST = { protocolVersion: 4, type: "exit-request" } as ExitBundleRequest

function mockProver(over: Partial<MobileV4Prover> = {}): MobileV4Prover {
  return {
    getBlockNumber: async () => 42,
    enumerateFrozenNotes: async () => ({ noteCount: 2, totalAmount: "300" }),
    buildProof: async () => ({
      amount: 300n,
      proof: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
      nullifiers: [
        { toString: () => "0x" + "66".repeat(32) },
        { toString: () => "0x" + "77".repeat(32) },
      ],
      signature: { toString: () => "0x" + "88".repeat(65) },
    }),
    isProvingAvailable: () => true,
    ...over,
  }
}

describe("makeMobileV4StackDeps", () => {
  it("maps proof material to an ExitBundleResult DTO", async () => {
    let t = 1000
    const deps = makeMobileV4StackDeps(mockProver(), { rollupVersion: 7, now: () => (t += 5) })
    const result = await deps.buildExitProof(REQUEST)
    expect(result.type).toBe("exit-result")
    expect(result.amount).toBe("300")
    expect(result.proof).toBe("0xdeadbeef")
    expect(result.nullifiers).toEqual(["0x" + "66".repeat(32), "0x" + "77".repeat(32)])
    expect(result.teeSignature).toBe("0x" + "88".repeat(65))
    expect(result.provingMs).toBeGreaterThanOrEqual(0)
    expect(deps.rollupVersion).toBe(7)
  })

  it("passes the frozen-notes aggregate through unchanged", async () => {
    const deps = makeMobileV4StackDeps(mockProver(), { rollupVersion: 7 })
    expect(await deps.enumerateFrozenNotes()).toEqual({ noteCount: 2, totalAmount: "300" })
  })

  it("preserves large amounts without precision loss", async () => {
    const big = 12_345_678_901_234_567_890n
    const deps = makeMobileV4StackDeps(
      mockProver({
        buildProof: async () => ({
          amount: big,
          proof: new Uint8Array([0x01]),
          nullifiers: [{ toString: () => "0x" + "11".repeat(32) }],
          signature: { toString: () => "0x1b" },
        }),
      }),
      { rollupVersion: 7 },
    )
    const r = await deps.buildExitProof(REQUEST)
    expect(r.amount).toBe(big.toString())
  })

  it("propagates a builder error unwrapped", async () => {
    const deps = makeMobileV4StackDeps(
      mockProver({
        buildProof: async () => {
          throw new Error("witness generation failed")
        },
      }),
      { rollupVersion: 7 },
    )
    await expect(deps.buildExitProof(REQUEST)).rejects.toThrow("witness generation failed")
  })

  it("fails loud when the native v4 proving backend is unavailable (U4)", async () => {
    const deps = makeMobileV4StackDeps(mockProver({ isProvingAvailable: () => false }), {
      rollupVersion: 7,
    })
    await expect(deps.buildExitProof(REQUEST)).rejects.toThrow(/v4 native proving backend unavailable/)
  })

  it("does not invoke the builder (no fallback) when proving is unavailable", async () => {
    let built = false
    const deps = makeMobileV4StackDeps(
      mockProver({
        isProvingAvailable: () => false,
        buildProof: async () => {
          built = true
          return null as never
        },
      }),
      { rollupVersion: 7 },
    )
    await expect(deps.buildExitProof(REQUEST)).rejects.toThrow()
    expect(built).toBe(false)
  })
})
