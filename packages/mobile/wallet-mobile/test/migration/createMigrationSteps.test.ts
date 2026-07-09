import { beforeEach, describe, expect, it } from "vitest"
import {
  advanceMigration,
  clearGenerationStacks,
  getGenerationStack,
  newMigrationRecord,
  type MigrationRecord,
} from "@obsidion/front-core"
import { createMigrationSteps, type CreateMigrationStepsArgs } from "@/migration/createMigrationSteps"
import type { MobileV4Prover } from "@/migration/v4StackDeps"
import type { ExitBundleRequest, ExitBundleResult } from "@obsidion/core/types"

const FROZEN_VERSION = 3702081260
const REQUEST = { protocolVersion: 4, type: "exit-request" } as ExitBundleRequest

function mockProver(over: Partial<MobileV4Prover> = {}): MobileV4Prover {
  return {
    getBlockNumber: async () => 99,
    enumerateFrozenNotes: async () => ({ noteCount: 2, totalAmount: "500" }),
    buildProof: async () => ({
      amount: 500n,
      proof: new Uint8Array([0xab, 0xcd]),
      nullifiers: [{ toString: () => "0x" + "66".repeat(32) }],
      signature: { toString: () => "0x" + "88".repeat(65) },
    }),
    isProvingAvailable: () => true,
    ...over,
  }
}

function steps(
  over: Partial<CreateMigrationStepsArgs> = {},
  onProof?: (r: ExitBundleResult) => void,
) {
  return createMigrationSteps({
    frozenVersion: FROZEN_VERSION,
    prover: mockProver(),
    buildRequest: () => REQUEST,
    onProof,
    ...over,
  })
}

describe("createMigrationSteps", () => {
  beforeEach(() => clearGenerationStacks())

  it("registers the v4 stack and buildExit returns the aggregate", async () => {
    let proof: ExitBundleResult | undefined
    const s = steps({}, (r) => (proof = r))
    const out = await s.buildExit(newMigrationRecord("m1", FROZEN_VERSION, 0))
    expect(out).toEqual({ amount: "500", freezeBlock: 99 })
    expect(getGenerationStack(FROZEN_VERSION).rollupVersion).toBe(FROZEN_VERSION)
    expect(proof?.type).toBe("exit-result")
    expect(proof?.amount).toBe("500")
  })

  it("buildExit is idempotent (re-run yields the same result, no submit)", async () => {
    const s = steps()
    const rec = newMigrationRecord("m1", FROZEN_VERSION, 0)
    const a = await s.buildExit(rec)
    const b = await s.buildExit(rec)
    expect(a).toEqual(b)
    await expect(s.submitWithdrawal(rec)).rejects.toThrow(/deferred/)
  })

  it("returns zero amount when nothing is exitable", async () => {
    const s = steps({
      prover: mockProver({ enumerateFrozenNotes: async () => ({ noteCount: 0, totalAmount: "0" }) }),
    })
    const out = await s.buildExit(newMigrationRecord("m1", FROZEN_VERSION, 0))
    expect(out.amount).toBe("0")
  })

  it("getGenerationStack throws for an unregistered version", () => {
    expect(() => getGenerationStack(424242)).toThrow(/No GenerationStack registered/)
  })

  it("submit/reclaim are deferred stubs; landed checks are false", async () => {
    const s = steps()
    const rec = newMigrationRecord("m1", FROZEN_VERSION, 0)
    expect(await s.reclaimed(rec)).toBe(false)
    expect(await s.withdrawalLanded(rec)).toBe(false)
    await expect(s.reclaim(rec)).rejects.toThrow(/deferred/)
  })

  it("advanceMigration builds the proof then halts at the deferred submission wall", async () => {
    const s = steps()
    const persisted: MigrationRecord[] = []
    const final = await advanceMigration(
      newMigrationRecord("m1", FROZEN_VERSION, 0),
      s,
      async (r) => {
        persisted.push(r)
      },
      () => 0,
    )
    expect(final.phase).toBe("failed")
    expect(final.error).toMatch(/deferred/)
    // The exit (proof) leg ran: a persisted record captured the exit amount.
    expect(persisted.some((r) => r.amount === "500")).toBe(true)
  })
})
