import { beforeEach, describe, expect, it, vi } from "vitest"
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
const L1_RECIPIENT = "0x" + "bb".repeat(20)
const REQUEST = {
  protocolVersion: 4,
  type: "exit-request",
  l1Recipient: L1_RECIPIENT,
} as unknown as ExitBundleRequest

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
    withdrawalLanded: async () => false,
    submitWithdrawal: async () => "0x" + "77".repeat(32),
    isProvingAvailable: () => true,
    ...over,
  }
}

function steps(over: Partial<CreateMigrationStepsArgs> = {}, onProof?: (r: ExitBundleResult) => void) {
  return createMigrationSteps({
    frozenVersion: FROZEN_VERSION,
    prover: mockProver(),
    buildRequest: () => REQUEST,
    onProof,
    ...over,
  })
}

const rec = () => newMigrationRecord("m1", FROZEN_VERSION, 0)

describe("createMigrationSteps", () => {
  beforeEach(() => clearGenerationStacks())

  it("registers the v4 stack and buildExit returns the aggregate", async () => {
    let proof: ExitBundleResult | undefined
    const s = steps({}, (r) => (proof = r))
    const out = await s.buildExit(rec())
    expect(out).toEqual({ amount: "500", freezeBlock: 99 })
    expect(getGenerationStack(FROZEN_VERSION).rollupVersion).toBe(FROZEN_VERSION)
    expect(proof?.type).toBe("exit-result")
    expect(proof?.amount).toBe("500")
  })

  it("returns zero amount when nothing is exitable", async () => {
    const s = steps({
      prover: mockProver({ enumerateFrozenNotes: async () => ({ noteCount: 0, totalAmount: "0" }) }),
    })
    expect((await s.buildExit(rec())).amount).toBe("0")
  })

  it("getGenerationStack throws for an unregistered version", () => {
    expect(() => getGenerationStack(424242)).toThrow(/No GenerationStack registered/)
  })

  // AE1: a landed refund short-circuits the non-idempotent submit even though the refundable set
  // is empty. Driven through the REAL flow (advanceMigration) so it exercises the landed→skip gate
  // in migrationFlow, not just the (structurally submit-free) withdrawalLanded step.
  it("withdrawalLanded true → advanceMigration skips submitWithdrawal (AE1)", async () => {
    const submitWithdrawal = vi.fn(async () => "0xshould-not-run")
    const reclaimDeps = {
      resolveOwnSipaAddress: async () => "0xSIPA",
      reclaimAlreadySent: async () => true, // already reclaimed → flow can reach done
      seedDepositRecord: async () => {},
      transferFromStealthEoa: vi.fn(async () => "0xr"),
    }
    const s = steps({ reclaimDeps, prover: mockProver({ withdrawalLanded: async () => true, submitWithdrawal }) })
    const final = await advanceMigration(rec(), s, async () => {}, () => 0)
    expect(submitWithdrawal).not.toHaveBeenCalled()
    expect(final.phase).toBe("done")
  })

  it("submitWithdrawal returns the tx hash as exitTxRef", async () => {
    const submitWithdrawal = vi.fn(async (r: string) => "0xhash:" + r)
    const s = steps({ prover: mockProver({ submitWithdrawal }) })
    const out = await s.submitWithdrawal(rec())
    expect(submitWithdrawal).toHaveBeenCalledWith(L1_RECIPIENT)
    expect(out.exitTxRef).toBe("0xhash:" + L1_RECIPIENT)
  })

  it("wraps each v4-runtime leg in the frozen-toolchain guard (before/after)", async () => {
    const order: string[] = []
    const s = steps({
      beforeExit: async () => void order.push("before"),
      afterExit: async () => void order.push("after"),
    })
    await s.withdrawalLanded(rec())
    await s.submitWithdrawal(rec())
    expect(order).toEqual(["before", "after", "before", "after"])
  })

  // Broadcast-to-mine window: a re-fire after the tx already broadcast reverts. afterExit
  // still restores the toolchain, and the error propagates so the record fails retryably.
  it("a reverting re-submit surfaces the error but still restores the toolchain (R5)", async () => {
    const afterExit = vi.fn(async () => {})
    const s = steps({
      afterExit,
      prover: mockProver({
        submitWithdrawal: async () => {
          throw new Error("execution reverted: nullifier already spent")
        },
      }),
    })
    await expect(s.submitWithdrawal(rec())).rejects.toThrow(/reverted/)
    expect(afterExit).toHaveBeenCalledTimes(1)
  })

  it("reclaim is a stub until its collaborators are wired (U5)", async () => {
    const s = steps()
    expect(await s.reclaimed(rec())).toBe(false)
    await expect(s.reclaim(rec())).rejects.toThrow(/not wired/)
  })

  it("without reclaimDeps, advanceMigration halts at the reclaim wall", async () => {
    const s = steps()
    const persisted: MigrationRecord[] = []
    const final = await advanceMigration(rec(), s, async (r) => void persisted.push(r), () => 0)
    expect(final.phase).toBe("failed")
    expect(final.error).toMatch(/not wired/)
    // The exit + submit legs ran: a persisted record captured the exit amount and the exitTxRef.
    expect(persisted.some((r) => r.amount === "500")).toBe(true)
    expect(persisted.some((r) => r.exitTxRef === "0x" + "77".repeat(32))).toBe(true)
    expect(final.failedFrom).toBe("reclaiming")
  })

  it("with reclaimDeps wired, advanceMigration reaches done (full loop)", async () => {
    const transferFromStealthEoa = vi.fn(async () => "0xreclaim")
    const reclaimDeps = {
      resolveOwnSipaAddress: async () => "0xSIPA",
      reclaimAlreadySent: async () => false,
      seedDepositRecord: vi.fn(async () => {}),
      transferFromStealthEoa,
    }
    const s = steps({ reclaimDeps })
    const final = await advanceMigration(rec(), s, async () => {}, () => 0)
    expect(final.phase).toBe("done")
    expect(transferFromStealthEoa).toHaveBeenCalledWith("0xSIPA", "500")
  })

  it("reclaimed true (EOA already emptied) skips the transfer on a re-drive", async () => {
    const transferFromStealthEoa = vi.fn(async () => "0xreclaim")
    const reclaimDeps = {
      resolveOwnSipaAddress: async () => "0xSIPA",
      reclaimAlreadySent: async () => true,
      seedDepositRecord: vi.fn(async () => {}),
      transferFromStealthEoa,
    }
    const s = steps({ reclaimDeps })
    expect(await s.reclaimed(rec())).toBe(true)
    const final = await advanceMigration(rec(), s, async () => {}, () => 0)
    expect(final.phase).toBe("done")
    expect(transferFromStealthEoa).not.toHaveBeenCalled()
  })
})
