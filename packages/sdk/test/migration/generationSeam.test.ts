import { describe, expect, it } from "vitest"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type {
  ExitBundleRequest,
  ExitBundleResult,
  FrozenNotesEnumeration,
  GenerationStack,
} from "@obsidion/core/types"
import { MigrationService } from "../../src/services/MigrationService.js"

/**
 * MigrationService.exitFrozenGeneration drives a frozen generation entirely
 * through the GenerationStack DTO seam — no Aztec types cross, no exit context
 * needed, no L1 submission. Pure unit test; the live E2E goes through the
 * dual-rollup harness.
 */

const REQUEST = { protocolVersion: 4, type: "exit-request" } as ExitBundleRequest
const RESULT: ExitBundleResult = {
  protocolVersion: 4,
  type: "exit-result",
  amount: "5000",
  proof: "0xabc123",
  nullifiers: ["0x" + "11".repeat(32)],
  teeSignature: "0xdef456",
  provingMs: 1000,
}
const L1_RECIPIENT = EthAddress.fromString(`0x${"aa".repeat(20)}`)
const NULLIFIER = Fr.fromString(`0x${"11".repeat(32)}`)
const PROOF = Buffer.from([0xde, 0xad])
const SIGNATURE = { toString: () => `0x${"88".repeat(65)}` }

function fakeStack(enumeration: FrozenNotesEnumeration) {
  const calls: string[] = []
  const stack: GenerationStack = {
    rollupVersion: 4,
    async syncToFreeze() {
      calls.push("syncToFreeze")
      return 777
    },
    async enumerateFrozenNotes() {
      calls.push("enumerate")
      return enumeration
    },
    async buildExitProof(request: ExitBundleRequest) {
      calls.push("prove")
      expect(request).toBe(REQUEST)
      return RESULT
    },
  }
  return { stack, calls }
}

// reclaim-only construction: no node/token/exit needed for the seam driver
const service = new MigrationService({ node: null as never, token: null as never })

describe("MigrationService.exitFrozenGeneration", () => {
  it("drives syncToFreeze → enumerate → buildExitProof through the DTO seam", async () => {
    const { stack, calls } = fakeStack({ noteCount: 2, totalAmount: "5000" })
    const out = await service.exitFrozenGeneration(stack, REQUEST)
    expect(calls).toEqual(["syncToFreeze", "enumerate", "prove"])
    expect(out.freezeBlock).toBe(777)
    expect(out.enumeration.totalAmount).toBe("5000")
    expect(out.result).toEqual(RESULT)
  })

  it("skips proving when the frozen generation holds nothing (result null)", async () => {
    const { stack, calls } = fakeStack({ noteCount: 0, totalAmount: "0" })
    const out = await service.exitFrozenGeneration(stack, REQUEST)
    expect(calls).toEqual(["syncToFreeze", "enumerate"])
    expect(out.result).toBeNull()
  })

  it("submits via the old v4 TEEPortal refundFrozenNotes interface", async () => {
    const calls: unknown[][] = []
    const oldPortal = {
      async getFreezeArchive() {
        return Fr.ONE
      },
      async freeze() {},
      async refundFrozenNotes(...args: unknown[]) {
        calls.push(args)
      },
    }
    const service = new MigrationService({
      node: null as never,
      token: null as never,
      exit: {
        portal: oldPortal,
        teeSigner: null as never,
        owner: null as never,
        resolveSpendMetadata: null as never,
      },
    })

    await service.submitExitToL1({
      l1Recipient: L1_RECIPIENT,
      amount: 5000n,
      nullifiers: [NULLIFIER],
      proof: PROOF,
      signature: SIGNATURE,
    })

    expect(calls).toEqual([
      [L1_RECIPIENT, 5000n, 0n, [NULLIFIER], PROOF, SIGNATURE, { waitForReceipt: true }],
    ])
  })
})
