import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  advanceMigration,
  clearGenerationStacks,
  getGenerationStack,
  newMigrationRecord,
  type MigrationRecord,
} from "@obsidion/front-core"
import {
  createMigrationSteps,
  humanizeEscrowError,
  type CreateMigrationStepsArgs,
} from "@/migration/createMigrationSteps"
import type { MobileV4Prover, MobileV4UnitOutcome } from "@/migration/v4StackDeps"
import type { ExitBundleRequest, ExitBundleResult } from "@obsidion/core/types"

const FROZEN_VERSION = 3702081260
const L1_RECIPIENT = "0x" + "bb".repeat(20)
const REQUEST = {
  protocolVersion: 4,
  type: "exit-request",
  l1Recipient: L1_RECIPIENT,
} as unknown as ExitBundleRequest

const accountOutcome = (over: Partial<MobileV4UnitOutcome> = {}): MobileV4UnitOutcome => ({
  key: "account",
  kind: "account",
  outcome: "exited",
  amount: "500",
  landed: false,
  ...over,
})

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
    unitOutcomes: async () => [accountOutcome()],
    submitWithdrawal: async () => "0x" + "77".repeat(32),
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
      prover: mockProver({
        enumerateFrozenNotes: async () => ({ noteCount: 0, totalAmount: "0" }),
        unitOutcomes: async () => [accountOutcome({ outcome: "empty", amount: "0" })],
      }),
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
      seedDepositRecord: async () => {},
    }
    const s = steps({
      reclaimDeps,
      prover: mockProver({ withdrawalLanded: async () => true, submitWithdrawal }),
    })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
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

  // Without collaborators, reclaim is a no-op (reclaimed → true) — in production createSteps
  // returns null before this point, so createMigrationSteps is only ever built with deps.
  it("reclaim is a no-op when collaborators are absent (reclaimed=true)", async () => {
    const s = steps()
    expect(await s.reclaimed(rec())).toBe(true)
    await expect(s.reclaim(rec())).resolves.toBeUndefined()
  })

  it("without reclaimDeps, advanceMigration still reaches done (reclaim skipped)", async () => {
    const s = steps()
    const persisted: MigrationRecord[] = []
    const final = await advanceMigration(
      rec(),
      s,
      async (r) => void persisted.push(r),
      () => 0,
    )
    expect(final.phase).toBe("done")
    // The exit + submit legs ran: a persisted record captured the exit amount and the exitTxRef.
    expect(persisted.some((r) => r.amount === "500")).toBe(true)
    expect(persisted.some((r) => r.exitTxRef === "0x" + "77".repeat(32))).toBe(true)
  })

  it("with reclaimDeps wired, reclaim seeds the SIPA deposit record and reaches done", async () => {
    const seedDepositRecord = vi.fn(async () => {})
    const reclaimDeps = { resolveOwnSipaAddress: async () => "0xSIPA", seedDepositRecord }
    const s = steps({ reclaimDeps })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("done")
    // Seeds at the freshly resolved own SIPA address (no v4 buildRequest / exit boot).
    expect(seedDepositRecord).toHaveBeenCalledWith("0xSIPA", "500")
  })

  it("a failing seed is non-fatal — the flow still reaches done", async () => {
    const reclaimDeps = {
      resolveOwnSipaAddress: async () => "0xSIPA",
      seedDepositRecord: vi.fn(async () => {
        throw new Error("store write failed")
      }),
    }
    const s = steps({ reclaimDeps })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("done")
  })
})

describe("createMigrationSteps — escrow exit units", () => {
  beforeEach(() => clearGenerationStacks())

  /**
   * A stateful prover fake for the multi-unit shape: submit lands every exited unit,
   * unitOutcomes reflects live landed state (like the runtime's chain reads).
   */
  function unitProver(initial: MobileV4UnitOutcome[], over: Partial<MobileV4Prover> = {}) {
    const outcomes = initial.map((o) => ({ ...o }))
    const exited = () => outcomes.filter((o) => o.outcome === "exited")
    const noteCount = exited().filter((o) => !o.landed).length
    const submitWithdrawal = vi.fn(async () => {
      for (const o of exited()) o.landed = true
      return "0x" + "77".repeat(32)
    })
    const prover = mockProver({
      enumerateFrozenNotes: async () => ({
        noteCount,
        totalAmount: exited()
          .filter((o) => !o.landed)
          .reduce((s, o) => s + BigInt(o.amount), 0n)
          .toString(),
      }),
      unitOutcomes: async () => outcomes.map((o) => ({ ...o })),
      withdrawalLanded: async () => exited().length > 0 && exited().every((o) => o.landed),
      submitWithdrawal,
      ...over,
    })
    return { prover, submitWithdrawal, outcomes }
  }

  const escrow = (key: string, over: Partial<MobileV4UnitOutcome> = {}): MobileV4UnitOutcome => ({
    key,
    kind: "escrow",
    outcome: "exited",
    amount: "10",
    landed: false,
    ...over,
  })

  // AE1: account 100 + two escrows of 10 — record amount is the raw aggregate "120".
  it("aggregates account + escrow amounts into the record total (AE1)", async () => {
    const { prover } = unitProver([
      accountOutcome({ amount: "100" }),
      escrow("0xa"),
      escrow("0xb"),
    ])
    const s = steps({ prover })
    expect((await s.buildExit(rec())).amount).toBe("120")
  })

  // AE2/F2: zero account notes + one escrow unit — the run walks to done on the escrow alone.
  it("escrow-only migration reaches done with the escrow amount (AE2)", async () => {
    const seedDepositRecord = vi.fn(async () => {})
    const markMigrated = vi.fn(async () => true)
    const { prover, submitWithdrawal } = unitProver([
      accountOutcome({ outcome: "empty", amount: "0" }),
      escrow("0xa"),
    ])
    const s = steps({
      prover,
      reclaimDeps: { resolveOwnSipaAddress: async () => "0xSIPA", seedDepositRecord },
      markMigrated,
    })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("10")
    expect(submitWithdrawal).toHaveBeenCalledTimes(1)
    expect(seedDepositRecord).toHaveBeenCalledWith("0xSIPA", "10")
    expect(markMigrated).toHaveBeenCalledWith("0xa")
  })

  // AE7: nothing exitable anywhere — done with amount 0, no submit, no seed.
  it("zero-exitable run completes done with amount 0 and no L1 tx (AE7)", async () => {
    const seedDepositRecord = vi.fn(async () => {})
    const { prover, submitWithdrawal } = unitProver([
      accountOutcome({ outcome: "empty", amount: "0" }),
      escrow("0xa", { outcome: "empty", amount: "0" }),
    ])
    const s = steps({
      prover,
      reclaimDeps: { resolveOwnSipaAddress: async () => "0xSIPA", seedDepositRecord },
    })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("0")
    expect(submitWithdrawal).not.toHaveBeenCalled()
    expect(seedDepositRecord).not.toHaveBeenCalled()
  })

  // AE4/AE6: resume with everything landed — no re-submit, and the landed escrow rows flip.
  it("landed resume skips submit and re-asserts migrated flips (AE4/AE6)", async () => {
    const markMigrated = vi.fn(async () => true)
    const { prover, submitWithdrawal } = unitProver([
      accountOutcome({ landed: true }),
      escrow("0xa", { landed: true }),
      escrow("0xempty", { outcome: "empty", amount: "0" }),
    ])
    const s = steps({
      prover,
      reclaimDeps: { resolveOwnSipaAddress: async () => "0xSIPA", seedDepositRecord: async () => {} },
      markMigrated,
    })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("done")
    expect(submitWithdrawal).not.toHaveBeenCalled()
    // R15: only the exited-and-landed escrow is ever flipped — never the empty unit, never
    // the account. The row is flipped on every landed pass (withdrawing + the reclaim
    // re-assert); markMigrated is monotonic so the repeats are harmless no-ops.
    const flipped = new Set(markMigrated.mock.calls.map((c) => c[0]))
    expect([...flipped]).toEqual(["0xa"])
    // Re-driving withdrawing re-asserts the same flip (monotonicity is the U1 flip's job).
    markMigrated.mockClear()
    await s.withdrawalLanded(rec())
    expect(markMigrated.mock.calls.map((c) => c[0])).toEqual(["0xa"])
  })

  it("a failing migrated flip is non-fatal (re-asserted next pass)", async () => {
    const markMigrated = vi.fn(async () => {
      throw new Error("storage locked")
    })
    const { prover } = unitProver([escrow("0xa", { landed: true })])
    const s = steps({ prover, markMigrated })
    await expect(s.withdrawalLanded(rec())).resolves.toBe(true)
  })

  // Flip-liveness (review finding): a landed escrow row flips even when a sibling unit is
  // still un-landed (aggregate withdrawalLanded false). Prior behavior gated the flip on the
  // aggregate, so the landed row's isMigrated was starved on every retry while the sibling failed.
  it("flips a landed row on a partial-landing pass (aggregate not landed)", async () => {
    const markMigrated = vi.fn(async () => true)
    const prover = mockProver({
      unitOutcomes: async () => [
        accountOutcome({ landed: true }),
        escrow("0xlanded", { landed: true }),
        escrow("0xpending", { landed: false }),
      ],
      // Aggregate: NOT everything landed (0xpending outstanding).
      withdrawalLanded: async () => false,
    })
    const s = steps({ prover, markMigrated })
    const landed = await s.withdrawalLanded(rec())
    expect(landed).toBe(false)
    // The landed escrow flips; the pending one and the account do not.
    expect(markMigrated.mock.calls.map((c) => c[0])).toEqual(["0xlanded"])
  })

  // A post-submit L1-read failure must not fail a record whose refunds already landed or
  // drop the exitTxRef — the flip re-asserts later instead.
  it("a post-submit row-flip read failure does not fail submitWithdrawal", async () => {
    let call = 0
    const prover = mockProver({
      unitOutcomes: async () => {
        // First call (steps.withdrawalLanded gate before submit) succeeds; the post-submit
        // call throws.
        if (++call >= 2) throw new Error("L1 read hiccup")
        return [accountOutcome()]
      },
      submitWithdrawal: async () => "0x" + "77".repeat(32),
    })
    const s = steps({ prover, markMigrated: vi.fn(async () => true) })
    const out = await s.submitWithdrawal(rec())
    expect(out.exitTxRef).toBe("0x" + "77".repeat(32))
  })

  // KTD7: an escrow failure fails the record with human copy; the tx hash stays for support.
  it("escrow failure surfaces human-readable copy in the record error", async () => {
    const failing = mockProver({
      unitOutcomes: async () => {
        throw new Error("v4 exit: paylink 0x12345678…: proving failed")
      },
    })
    const s = steps({
      prover: failing,
      describePaylink: async (prefix) => (prefix === "0x12345678" ? "to alice ($10)" : null),
    })
    const persisted: MigrationRecord[] = []
    const final = await advanceMigration(
      rec(),
      s,
      async (r) => void persisted.push(r),
      () => 0,
    )
    expect(final.phase).toBe("failed")
    expect(final.failedFrom).toBe("exiting")
    expect(final.error).toContain("to alice ($10)")
    expect(final.error).toContain("0x12345678")
  })
})

describe("humanizeEscrowError", () => {
  it("rewrites a runtime escrow failure with the row's human label", async () => {
    const out = await humanizeEscrowError(
      "v4 exit: paylink 0x12345678…: parse failed",
      async () => "to bob ($25)",
    )
    expect(out).toBe("Couldn't migrate the paylink to bob ($25). Tap retry to try again. (0x12345678…)")
  })

  it("passes non-escrow errors and unknown rows through verbatim", async () => {
    expect(await humanizeEscrowError("rpc down", async () => "to bob")).toBe("rpc down")
    expect(
      await humanizeEscrowError("v4 exit: paylink 0x12345678…: boom", async () => null),
    ).toBe("v4 exit: paylink 0x12345678…: boom")
    expect(await humanizeEscrowError("v4 exit: paylink 0x12345678…: boom", undefined)).toBe(
      "v4 exit: paylink 0x12345678…: boom",
    )
  })
})
