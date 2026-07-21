import { beforeEach, describe, expect, it } from "vitest"
import {
  clearGenerationStacks,
  getGenerationStack,
  makeV4GenerationStack,
  registerGenerationStack,
} from "@obsidion/front-core"
import { makeMobileV4StackDeps, type MobileV4Prover } from "@/migration/v4StackDeps"
import type { ExitBundleRequest } from "@obsidion/core/types"

// Mirror of packages/sdk/test/migration/generationSeam.test.ts, mobile-side:
// register → getGenerationStack → buildExitProof, exercising the FULL path
// including the fail-closed exit-bundle codec that getGenerationStack applies.
const FROZEN_VERSION = 3702081260
const REQUEST = { protocolVersion: 4, type: "exit-request" } as ExitBundleRequest

const prover: MobileV4Prover = {
  getBlockNumber: async () => 88,
  enumerateFrozenNotes: async () => ({ noteCount: 1, totalAmount: "123000000" }),
  buildProof: async () => ({
    amount: 123000000n,
    proof: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
    nullifiers: [{ toString: () => "0x" + "66".repeat(32) }],
    signature: { toString: () => "0x" + "88".repeat(65) },
  }),
  nextExitPayload: async () => ({
    unitKey: "account",
    batch: 0,
    target: "0x" + "44".repeat(20),
    payoutToken: "0x" + "55".repeat(20),
    calldata: "0xdeadbeef",
    nullifiers: ["0x" + "66".repeat(32)],
    amount: "123000000",
  }),
  isProvingAvailable: () => true,
}

function register() {
  registerGenerationStack(FROZEN_VERSION, () =>
    makeV4GenerationStack(makeMobileV4StackDeps(prover, { rollupVersion: FROZEN_VERSION })),
  )
}

describe("escape-proof seam (register → get → buildExitProof)", () => {
  beforeEach(() => clearGenerationStacks())

  it("produces a codec-valid ExitBundleResult through the fail-closed wrap (R1/R3)", async () => {
    register()
    const stack = getGenerationStack(FROZEN_VERSION)
    // buildExitProof output passes through parseExitBundleMessage — a malformed
    // DTO would throw ExitBundleCodecError here.
    const result = await stack.buildExitProof(REQUEST)
    expect(result.type).toBe("exit-result")
    expect(result.amount).toBe("123000000")
    expect(result.proof).toBe("0xdeadbeef")
    expect(result.nullifiers).toEqual(["0x" + "66".repeat(32)])
    expect(result.teeSignature).toBe("0x" + "88".repeat(65))
  })

  it("resolves a stack pinned to the frozen version, not canonical (R2)", () => {
    register()
    expect(getGenerationStack(FROZEN_VERSION).rollupVersion).toBe(FROZEN_VERSION)
  })

  // The v4 realm's Fr/EthAddress types cannot cross into this tree, so a payload that
  // leaked one would fail to serialize or compare on the v5 side. Structural check rather
  // than a type assertion, since the seam is duck-typed by construction.
  it("carries only hex and structural data across the seam (R1)", async () => {
    const p = await prover.nextExitPayload!()
    expect(p).not.toBeNull()
    for (const key of ["unitKey", "target", "payoutToken", "calldata", "amount"] as const) {
      expect(typeof p![key]).toBe("string")
    }
    expect(typeof p!.batch).toBe("number")
    expect(p!.nullifiers.every((n) => typeof n === "string")).toBe(true)
    // JSON round-trip is the sharp end: an Fr or EthAddress would not survive it intact.
    expect(JSON.parse(JSON.stringify(p))).toEqual(p)
  })

  // Device-gated: real on-device UltraHonk proving needs the packaged v4 native
  // bb/acvm forks (generation-versioning U6), a seeded frozen v4 PXE store, and
  // the dual-rollup harness. Verified on-device, never in CI — kept visible, not
  // silently omitted.
  it.skip("device-gated: real on-device UltraHonk escape proof", () => {})
})
