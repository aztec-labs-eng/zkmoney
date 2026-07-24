import { beforeEach, describe, expect, it, vi } from "vitest"

// The frozen window binds the generation's toolchain as it takes the lease, so the test version
// needs a registered factory. Native JSI can't load under node — a stub satisfies the registry.
vi.mock("@obsidion/aztec-react-native-prover", () => ({ BBRNPrivateKernelProver: class {} }))
vi.mock("@obsidion/aztec-react-native-simulator", () => ({ ACVMRNSimulator: class {} }))
vi.mock("@aztec/bb.js", () => ({ setBbGeneration: () => {} }))
vi.mock("@aztec/noir-acvm_js", () => ({
  resolveAcvmNative: () => undefined,
  setAcvmGeneration: () => {},
}))
vi.mock("@aztec/noir-noirc_abi", () => ({ setNoircGeneration: () => {} }))
vi.mock("../../modules/noir-prover", () => ({ setHonkGeneration: () => {} }))
import {
  advanceMigration,
  clearGenerationStacks,
  getGenerationStack,
  MAX_DEPOSIT_ATTEMPTS,
  newMigrationRecord,
  retryMigrationRecord,
  type MigrationRecord,
} from "@obsidion/front-core"
import {
  createMigrationSteps,
  humanizeEscrowError,
  type CreateMigrationStepsArgs,
} from "@/migration/createMigrationSteps"
import type { MobileV4Prover, MobileV4UnitOutcome } from "@/migration/v4StackDeps"
import type { ExitBundleRequest, ExitBundleResult } from "@obsidion/core/types"
import {
  registerGenerationToolchain,
  withCanonicalToolchainLease,
} from "@/platform/generationToolchain"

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
  // The real seam selects from UNSPENT candidates, so a batch that executed is never re-offered.
  // Model that: one batch, offered once.
  let offered = false
  return {
    getBlockNumber: async () => 99,
    enumerateFrozenNotes: async () => ({ noteCount: 2, totalAmount: "500" }),
    buildProof: async () => ({
      amount: 500n,
      proof: new Uint8Array([0xab, 0xcd]),
      nullifiers: [{ toString: () => "0x" + "66".repeat(32) }],
      signature: { toString: () => "0x" + "88".repeat(65) },
    }),
    withdrawalLanded: async () => offered,
    unitOutcomes: async () => [accountOutcome()],
    submitWithdrawal: async () => "0x" + "77".repeat(32),
    nextExitPayload: async (req?: { skipUnitKeys?: string[] }) => {
      if (offered || req?.skipUnitKeys?.includes(PAYLOAD.unitKey)) return null
      offered = true
      return PAYLOAD
    },
    nullifiersSpent: async () => true,
    isProvingAvailable: () => true,
    ...over,
  }
}

const PAYLOAD = {
  unitKey: "account",
  batch: 0,
  target: "0x" + "44".repeat(20),
  payoutToken: "0x" + "55".repeat(20),
  calldata: "0xdeadbeef",
  nullifiers: ["0x" + "66".repeat(32)],
  amount: "500",
}

const OPERATION_ID = "0x" + "99".repeat(32)

const defaultBroadcast = async (ps: (typeof PAYLOAD)[]) =>
  ps.map((p) => ({
    unitKey: p.unitKey,
    batch: p.batch,
    operationId: OPERATION_ID,
    broadcastAtL2Block: 1234,
    nullifiers: p.nullifiers,
  }))

function steps(
  over: Partial<CreateMigrationStepsArgs> = {},
  onProof?: (r: ExitBundleResult) => void,
) {
  return createMigrationSteps({
    frozenVersion: FROZEN_VERSION,
    prover: mockProver(),
    buildRequest: () => REQUEST,
    broadcastOperations: defaultBroadcast,
    canonicalAccount: async () => "0xaccount",
    finalizedL2Block: async () => 0,
    onProof,
    ...over,
  })
}

const rec = () => newMigrationRecord("m1", FROZEN_VERSION, 0)

/**
 * Stateful prover fake for the multi-unit shape: a unit lands once its operation is broadcast,
 * `unitOutcomes` reflects live landed state (like the runtime's chain reads), and `nextExitPayload`
 * honours the caller's skip gate — a unit with an operation in flight yields nothing.
 */
function unitProver(initial: MobileV4UnitOutcome[], over: Partial<MobileV4Prover> = {}) {
  const outcomes = initial.map((o) => ({ ...o }))
  const exited = () => outcomes.filter((o) => o.outcome === "exited")
  const noteCount = exited().filter((o) => !o.landed).length
  const nextExitPayload = vi.fn(async (req?: { skipUnitKeys?: string[] }) => {
    const skip = new Set(req?.skipUnitKeys ?? [])
    const unit = exited().find((o) => !o.landed && !skip.has(o.key))
    return unit ? { ...PAYLOAD, unitKey: unit.key, amount: unit.amount } : null
  })
  const broadcastOperations = vi.fn(async (payloads: (typeof PAYLOAD)[]) =>
    payloads.map((payload) => {
      const unit = outcomes.find((o) => o.key === payload.unitKey)
      if (unit) unit.landed = true
      return {
        unitKey: payload.unitKey,
        batch: payload.batch,
        operationId: OPERATION_ID,
        broadcastAtL2Block: 1234,
        nullifiers: payload.nullifiers,
      }
    }),
  )
  const buildProof = vi.fn(async () => ({
    amount: 70n,
    proof: new Uint8Array([0xab]),
    nullifiers: [{ toString: () => "0x" + "66".repeat(32) }],
    signature: { toString: () => "0x" + "88".repeat(65) },
  }))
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
    nextExitPayload,
    buildProof,
    ...over,
  })
  return { prover, broadcastOperations, nextExitPayload, buildProof, outcomes }
}

registerGenerationToolchain(FROZEN_VERSION, () => ({ simulator: {}, prover: {} }) as never)

describe("createMigrationSteps", () => {
  beforeEach(() => clearGenerationStacks())

  it("registers the v4 stack and buildExit returns the aggregate", async () => {
    let proof: ExitBundleResult | undefined
    const s = steps({}, (r) => (proof = r))
    const out = await s.buildExit(rec())
    expect(out).toEqual({ amount: "500", freezeBlock: 99, residuals: [], depositAttempts: {} })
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

  // AE1: the submit seam checks chain spentness and returns no payload for a landed refund, then
  // the aggregate reconcile advances the flow. No operation reaches the broadcaster.
  it("landed refund → submit seam yields no payload before aggregate reconcile (AE1)", async () => {
    const unitLanded = vi.fn(async () => true)
    const nextExitPayload = vi.fn(async () => ((await unitLanded()) ? null : PAYLOAD))
    const broadcastOperations = vi.fn(defaultBroadcast)
    const s = steps({
      broadcastOperations,
      prover: mockProver({ withdrawalLanded: async () => true, nextExitPayload }),
    })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(nextExitPayload).toHaveBeenCalledTimes(1)
    expect(unitLanded).toHaveBeenCalledTimes(1)
    expect(broadcastOperations).not.toHaveBeenCalled()
    expect(final.phase).toBe("done")
  })

  it("broadcasts one payload and returns its operation entry", async () => {
    const broadcastOperations = vi.fn(defaultBroadcast)
    const s = steps({ broadcastOperations })
    const out = await s.submitWithdrawal(rec())
    expect(broadcastOperations).toHaveBeenCalledWith([PAYLOAD])
    expect(out).toEqual({
      kind: "broadcast-many",
      entries: [
        {
          unitKey: "account",
          batch: 0,
          entry: {
            operationId: OPERATION_ID,
            broadcastAtL2Block: 1234,
            nullifiers: PAYLOAD.nullifiers,
            state: "broadcast",
          },
        },
      ],
    })
  })

  it("fills one batch with distinct units, gating each selected unit out of the next pick", async () => {
    const seen: string[][] = []
    const units = ["account", "0xa", "0xb"]
    const nextExitPayload = vi.fn(async (req?: { skipUnitKeys?: string[] }) => {
      seen.push([...(req?.skipUnitKeys ?? [])])
      const next = units.find((u) => !req?.skipUnitKeys?.includes(u))
      return next ? { ...PAYLOAD, unitKey: next } : null
    })
    const broadcastOperations = vi.fn(defaultBroadcast)
    const s = steps({ broadcastOperations, prover: mockProver({ nextExitPayload }) })
    const out = await s.submitWithdrawal(rec())

    // One broadcast, three distinct payloads, and every selection saw the prior picks gated.
    expect(broadcastOperations).toHaveBeenCalledTimes(1)
    expect(broadcastOperations.mock.calls[0]?.[0]?.map((p: typeof PAYLOAD) => p.unitKey)).toEqual(units)
    expect(seen).toEqual([[], ["account"], ["account", "0xa"], ["account", "0xa", "0xb"]])
    expect(out.kind).toBe("broadcast-many")
    if (out.kind === "broadcast-many") {
      expect(out.entries.map((e) => e.unitKey)).toEqual(units)
      expect(out.failure).toBeUndefined()
    }
  })

  it("caps a pass at MAX_EXIT_CALLS_PER_TX payloads; the rest wait for the next pass", async () => {
    const units = ["u1", "u2", "u3", "u4", "u5"]
    const nextExitPayload = vi.fn(async (req?: { skipUnitKeys?: string[] }) => {
      const next = units.find((u) => !req?.skipUnitKeys?.includes(u))
      return next ? { ...PAYLOAD, unitKey: next } : null
    })
    const broadcastOperations = vi.fn(defaultBroadcast)
    const s = steps({ broadcastOperations, prover: mockProver({ nextExitPayload }) })
    const out = await s.submitWithdrawal(rec())

    expect(broadcastOperations).toHaveBeenCalledTimes(1)
    const sent = broadcastOperations.mock.calls[0]?.[0] ?? []
    expect(sent).toHaveLength(4)
    expect(sent.map((p: typeof PAYLOAD) => p.unitKey)).toEqual(["u1", "u2", "u3", "u4"])
    expect(out.kind).toBe("broadcast-many")
    if (out.kind === "broadcast-many") expect(out.entries).toHaveLength(4)
  })

  it("a failing batched broadcast rejects with no entries (all proofs built, send failed)", async () => {
    const units = ["u1", "u2"]
    const nextExitPayload = vi.fn(async (req?: { skipUnitKeys?: string[] }) => {
      const next = units.find((u) => !req?.skipUnitKeys?.includes(u))
      return next ? { ...PAYLOAD, unitKey: next } : null
    })
    const broadcastOperations = vi.fn(async () => {
      throw new Error("batched send reverted")
    })
    const s = steps({ broadcastOperations, prover: mockProver({ nextExitPayload }) })
    await expect(s.submitWithdrawal(rec())).rejects.toThrow(/batched send reverted/)
    expect(broadcastOperations).toHaveBeenCalledTimes(1)
    expect(broadcastOperations.mock.calls[0]?.[0]).toHaveLength(2)
  })

  it("a prover that ignores the skip gate truncates the batch loudly, not silently", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    // Always offers u1 regardless of the skip set — the contract violation shape.
    const nextExitPayload = vi.fn(async () => ({ ...PAYLOAD, unitKey: "u1" }))
    const broadcastOperations = vi.fn(defaultBroadcast)
    const s = steps({ broadcastOperations, prover: mockProver({ nextExitPayload }) })
    const out = await s.submitWithdrawal(rec())
    expect(out.kind).toBe("broadcast-many")
    if (out.kind === "broadcast-many") expect(out.entries.map((e) => e.unitKey)).toEqual(["u1"])
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/re-offered gated unit u1/))
    warn.mockRestore()
  })

  it("a mid-fill proof failure broadcasts what proved and carries the failure (partial batch)", async () => {
    const units = ["u1", "u2"]
    let calls = 0
    const nextExitPayload = vi.fn(async (req?: { skipUnitKeys?: string[] }) => {
      calls++
      if (calls === 3) throw new Error("archive resolve exhausted")
      const next = units.find((u) => !req?.skipUnitKeys?.includes(u))
      return next ? { ...PAYLOAD, unitKey: next } : null
    })
    const broadcastOperations = vi.fn(defaultBroadcast)
    const s = steps({ broadcastOperations, prover: mockProver({ nextExitPayload }) })
    const out = await s.submitWithdrawal(rec())

    // The two proven payloads still went out as one tx; the third's failure rides the result.
    expect(broadcastOperations).toHaveBeenCalledTimes(1)
    expect(broadcastOperations.mock.calls[0]?.[0]).toHaveLength(2)
    expect(out.kind).toBe("broadcast-many")
    if (out.kind === "broadcast-many") {
      expect(out.entries.map((e) => e.unitKey)).toEqual(["u1", "u2"])
      expect((out.failure?.error as Error).message).toMatch(/archive resolve exhausted/)
    }
  })

  it("late execution skips the stale rebuild and permits the next slice", async () => {
    const staleNullifiers = ["0x" + "11".repeat(32)]
    let landed = false
    const nullifiersSpent = vi.fn(async (nullifiers: string[]) => nullifiers === staleNullifiers)
    const nextExitPayload = vi.fn(
      async (request?: { rebuild?: unknown; skipUnitKeys?: string[] }) => {
        if (request?.rebuild) throw new Error("spent stale batch must not rebuild")
        if (request?.skipUnitKeys?.includes(PAYLOAD.unitKey)) return null
        return { ...PAYLOAD, batch: 1 }
      },
    )
    const broadcastOperations = vi.fn(async (payloads: (typeof PAYLOAD)[]) => {
      landed = true
      return defaultBroadcast(payloads)
    })
    const s = steps({
      broadcastOperations,
      prover: mockProver({
        nullifiersSpent,
        nextExitPayload,
        unitOutcomes: async () => [accountOutcome({ landed })],
        withdrawalLanded: async () => landed,
      }),
    })
    const stale: MigrationRecord = {
      ...rec(),
      phase: "withdrawing",
      amount: "500",
      freezeBlock: 99,
      operations: {
        account: {
          0: {
            operationId: OPERATION_ID,
            broadcastAtL2Block: 1234,
            nullifiers: staleNullifiers,
            state: "stale",
          },
        },
      },
    }

    await expect(s.reconcileOperations(stale)).resolves.toMatchObject({
      account: { 0: { state: "executed" } },
    })
    const final = await advanceMigration(stale, s, async () => {}, () => 0)

    expect(final.phase).toBe("done")
    expect(nullifiersSpent).toHaveBeenCalledWith(staleNullifiers)
    expect(nextExitPayload.mock.calls.every(([req]) => req?.rebuild === undefined)).toBe(true)
    expect(broadcastOperations).toHaveBeenCalledTimes(1)
    expect(final.operations?.account?.[1]?.state).toBe("broadcast")
  })

  it("rebuilds the first unspent stale batch after skipping a spent stale batch", async () => {
    const spentNullifiers = ["0x" + "11".repeat(32)]
    const unspentNullifiers = ["0x" + "22".repeat(32)]
    const nullifiersSpent = vi.fn(async (nullifiers: string[]) => nullifiers === spentNullifiers)
    const nextExitPayload = vi.fn(async () => null)
    const s = steps({ prover: mockProver({ nullifiersSpent, nextExitPayload }) })
    const record: MigrationRecord = {
      ...rec(),
      operations: {
        account: {
          0: {
            operationId: OPERATION_ID,
            broadcastAtL2Block: 1234,
            nullifiers: spentNullifiers,
            state: "stale",
          },
        },
        escrow: {
          0: {
            operationId: "0x" + "88".repeat(32),
            broadcastAtL2Block: 1235,
            nullifiers: unspentNullifiers,
            state: "stale",
          },
        },
      },
    }

    await expect(s.submitWithdrawal(record)).resolves.toEqual({ kind: "none-remaining" })
    // The spent stale is skipped; the unspent one gets its rebuild attempt, and a null rebuild
    // falls through to one fresh selection before the pass reports exhaustion.
    expect(nextExitPayload).toHaveBeenCalledTimes(2)
    expect(nextExitPayload).toHaveBeenNthCalledWith(1, {
      rebuild: { unitKey: "escrow", batch: 0, nullifiers: unspentNullifiers },
    })
    expect(nextExitPayload.mock.calls[1]?.[0]?.rebuild).toBeUndefined()
  })

  it("a stale rebuild and a fresh unit share one batched transaction", async () => {
    const unspentNullifiers = ["0x" + "22".repeat(32)]
    const nullifiersSpent = vi.fn(async () => false)
    const nextExitPayload = vi.fn(
      async (request?: { rebuild?: { unitKey: string; batch: number }; skipUnitKeys?: string[] }) => {
        if (request?.rebuild) return { ...PAYLOAD, unitKey: "escrow", batch: 2 }
        const fresh = ["account"].find((u) => !request?.skipUnitKeys?.includes(u))
        return fresh ? { ...PAYLOAD, unitKey: fresh } : null
      },
    )
    const broadcastOperations = vi.fn(defaultBroadcast)
    const s = steps({ broadcastOperations, prover: mockProver({ nullifiersSpent, nextExitPayload }) })
    const record: MigrationRecord = {
      ...rec(),
      operations: {
        escrow: {
          2: {
            operationId: "0x" + "88".repeat(32),
            broadcastAtL2Block: 1235,
            nullifiers: unspentNullifiers,
            state: "stale",
          },
        },
      },
    }
    const out = await s.submitWithdrawal(record)
    expect(broadcastOperations).toHaveBeenCalledTimes(1)
    const sent = broadcastOperations.mock.calls[0]?.[0] ?? []
    expect(sent.map((p: typeof PAYLOAD) => p.unitKey)).toEqual(["escrow", "account"])
    expect(out.kind).toBe("broadcast-many")
    if (out.kind === "broadcast-many") {
      expect(out.entries.map((e) => `${e.unitKey}#${e.batch}`)).toEqual(["escrow#2", "account#0"])
    }
  })

  // The lease was built and then not taken, which left the whole exclusion mechanism dead for
  // the exit path: a canonical pass already in flight would keep running while the exit flipped
  // the native fork underneath it, and a wrong-fork proof is silent.
  it("holds the frozen toolchain lease for each v4-runtime leg", async () => {
    const s = steps()
    let canonicalRan = false
    const canonical = withCanonicalToolchainLease(async () => {
      canonicalRan = true
    })
    const landed = s.withdrawalLanded(rec())
    // The canonical pass must be able to finish; the frozen leg queues behind it rather than
    // rebinding under it.
    await canonical
    expect(canonicalRan).toBe(true)
    await landed
  })

  it("wraps each v4-runtime leg in the frozen-toolchain guard (before/after)", async () => {
    const order: string[] = []
    const s = steps({
      beforeExit: async () => void order.push("before"),
      afterExit: async () => void order.push("after"),
    })
    await s.withdrawalLanded(rec())
    await s.submitWithdrawal(rec())
    // The broadcast step opens the frozen window twice — once to build the payload, once for
    // the post-broadcast row flip — and the broadcast itself runs BETWEEN them, on the
    // canonical binding. `withdrawing` deliberately spans both toolchains.
    expect(order).toEqual(["before", "after", "before", "after", "before", "after"])
  })

  // Broadcast-to-mine window: a re-fire after the tx already broadcast reverts. afterExit
  // still restores the toolchain, and the error propagates so the record fails retryably.
  it("a reverting re-submit surfaces the error but still restores the toolchain", async () => {
    const afterExit = vi.fn(async () => {})
    const s = steps({
      afterExit,
      prover: mockProver({
        nextExitPayload: async () => {
          throw new Error("execution reverted: nullifier already spent")
        },
      }),
    })
    await expect(s.submitWithdrawal(rec())).rejects.toThrow(/reverted/)
    expect(afterExit).toHaveBeenCalledTimes(1)
  })

  // Straight-to-SIPA: the reclaim phase moves no value and seeds no deposit record — the
  // refunds already delivered to the user's SIPA address, where normal discovery lands them.
  // Without markMigrated there is nothing left to re-assert either (reclaimed → true).
  it("reclaim is a no-op without markMigrated (reclaimed=true)", async () => {
    const s = steps()
    expect(await s.reclaimed(rec())).toBe(true)
    await expect(s.reclaim(rec())).resolves.toBeUndefined()
  })

  it("advanceMigration reaches done through exit + submit alone", async () => {
    const s = steps()
    const persisted: MigrationRecord[] = []
    const final = await advanceMigration(
      rec(),
      s,
      async (r) => void persisted.push(r),
      () => 0,
    )
    expect(final.phase).toBe("done")
    // The exit + broadcast legs ran: a persisted record captured the amount and the operation.
    expect(persisted.some((r) => r.amount === "500")).toBe(true)
    expect(persisted.some((r) => r.operations?.account?.[0]?.operationId === OPERATION_ID)).toBe(
      true,
    )
  })

  it("a failing final flip pass in reclaim is non-fatal — the flow still reaches done", async () => {
    const markMigrated = vi.fn(async () => {
      throw new Error("storage locked")
    })
    const s = steps({
      prover: mockProver({
        unitOutcomes: async () => [
          { key: "0xa", kind: "escrow", outcome: "exited", amount: "500", landed: true },
        ],
        withdrawalLanded: async () => true,
      }),
      markMigrated,
    })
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

  const escrow = (key: string, over: Partial<MobileV4UnitOutcome> = {}): MobileV4UnitOutcome => ({
    key,
    kind: "escrow",
    outcome: "exited",
    amount: "10",
    landed: false,
    ...over,
  })

  // A build-failed escrow reads empty+transient — it must block done and count an attempt,
  // exactly like a transient deposit (silent drop would strand the frozen paylink).
  it("transient escrow → failed with the attempt counted", async () => {
    const { prover } = unitProver([
      accountOutcome(),
      escrow("0xa", { outcome: "empty", amount: "0", reason: "transient" }),
    ])
    const s = steps({ prover })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("failed")
    expect(final.failedFrom).toBe("exiting")
    expect(final.depositAttempts).toEqual({ "0xa": 1 })
  })

  // AE1: account 100 + two escrows of 10 — record amount is the raw aggregate "120".
  it("aggregates account + escrow amounts into the record total (AE1)", async () => {
    const { prover } = unitProver([accountOutcome({ amount: "100" }), escrow("0xa"), escrow("0xb")])
    const s = steps({ prover })
    expect((await s.buildExit(rec())).amount).toBe("120")
  })

  // AE2/F2: zero account notes + one escrow unit — the run walks to done on the escrow alone.
  it("escrow-only migration reaches done with the escrow amount (AE2)", async () => {
    const markMigrated = vi.fn(async () => true)
    const { prover, broadcastOperations } = unitProver([
      accountOutcome({ outcome: "empty", amount: "0" }),
      escrow("0xa"),
    ])
    const s = steps({ prover, broadcastOperations, markMigrated })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("10")
    expect(broadcastOperations).toHaveBeenCalledTimes(1)
    expect(markMigrated).toHaveBeenCalledWith("0xa")
  })

  // AE7: nothing exitable anywhere — done with amount 0, no submit.
  it("zero-exitable run completes done with amount 0 and no L1 tx (AE7)", async () => {
    const { prover, broadcastOperations } = unitProver([
      accountOutcome({ outcome: "empty", amount: "0" }),
      escrow("0xa", { outcome: "empty", amount: "0" }),
    ])
    const s = steps({ prover, broadcastOperations })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("0")
    expect(broadcastOperations).not.toHaveBeenCalled()
  })

  // AE4/AE6: resume with everything landed — no re-submit, and the landed escrow rows flip.
  it("landed resume skips submit and re-asserts migrated flips (AE4/AE6)", async () => {
    const markMigrated = vi.fn(async () => true)
    const { prover, broadcastOperations } = unitProver([
      accountOutcome({ landed: true }),
      escrow("0xa", { landed: true }),
      escrow("0xempty", { outcome: "empty", amount: "0" }),
    ])
    const s = steps({ prover, broadcastOperations, markMigrated })
    const final = await advanceMigration(
      rec(),
      s,
      async () => {},
      () => 0,
    )
    expect(final.phase).toBe("done")
    expect(broadcastOperations).not.toHaveBeenCalled()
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
    await expect(s.withdrawalLanded(rec())).resolves.toMatchObject({ landed: true })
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
    expect(landed).toMatchObject({ landed: false })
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
      nextExitPayload: async () => PAYLOAD,
    })
    const s = steps({ prover, markMigrated: vi.fn(async () => true) })
    const out = await s.submitWithdrawal(rec())
    expect(out).toMatchObject({ kind: "broadcast-many", entries: [{ unitKey: "account" }] })
  })

  // An escrow failure fails the record with human copy; the tx hash stays for support.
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

describe("createMigrationSteps — deposit exit units", () => {
  beforeEach(() => clearGenerationStacks())

  const deposit = (key: string, over: Partial<MobileV4UnitOutcome> = {}): MobileV4UnitOutcome => ({
    key,
    kind: "deposit",
    outcome: "exited",
    amount: "70",
    landed: false,
    ...over,
  })

  const drive = (s: ReturnType<typeof steps>, record = rec()) =>
    advanceMigration(
      record,
      s,
      async () => {},
      () => 0,
    )

  // an already-claimed deposit is a benign drop — excluded from the amount, run completes.
  it("already-claimed deposit → done with the deposit excluded from the amount", async () => {
    const { prover, broadcastOperations } = unitProver([
      accountOutcome({ amount: "500" }),
      deposit("0xsipa:5", { outcome: "empty", reason: "already-claimed" }),
    ])
    const final = await drive(steps({ prover, broadcastOperations }))
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("500")
  })

  it("an all-benign run still completes at amount 0 (no false full-recovery)", async () => {
    const { prover, broadcastOperations } = unitProver([
      deposit("0xsipa:5", { outcome: "empty", reason: "already-claimed" }),
    ])
    const final = await drive(steps({ prover, broadcastOperations }))
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("0")
    expect(broadcastOperations).not.toHaveBeenCalled()
  })

  // a transient deposit terminalizes (retry path) and counts the attempt on the record.
  it("transient deposit → failed with the attempt counted; retry re-attempts", async () => {
    const { prover } = unitProver([
      accountOutcome(),
      deposit("0xdead:1", { outcome: "empty", reason: "transient" }),
    ])
    const s = steps({ prover })
    const failed = await drive(s)
    expect(failed.phase).toBe("failed")
    expect(failed.failedFrom).toBe("exiting")
    expect(failed.depositAttempts).toEqual({ "0xdead:1": 1 })
    const retried = await drive(s, retryMigrationRecord(failed))
    expect(retried.phase).toBe("failed")
    expect(retried.depositAttempts).toEqual({ "0xdead:1": 2 })
  })

  // FAIL-CLOSED: anything outside the closed outcome shape terminalizes — never drop, never done.
  it.each([
    [{ key: "account", kind: "account", outcome: "partially-exited", amount: "5", landed: false }],
    [
      {
        key: "0xs:1",
        kind: "deposit",
        outcome: "empty",
        reason: "shrug",
        amount: "5",
        landed: false,
      },
    ],
    [{ key: "0xs:1", kind: "vault", outcome: "exited", amount: "5", landed: false }],
    [
      {
        key: "0xa",
        kind: "escrow",
        outcome: "empty",
        reason: "already-claimed",
        amount: "0",
        landed: false,
      },
    ],
    [
      {
        key: "0xs:1",
        kind: "deposit",
        outcome: "exited",
        reason: "already-claimed",
        amount: "5",
        landed: false,
      },
    ],
    [
      {
        key: "account",
        kind: "account",
        outcome: "exited",
        reason: "already-claimed",
        amount: "5",
        landed: false,
      },
    ],
  ])("unrecognized outcome shape %j → terminalizes", async (bad) => {
    const { prover } = unitProver([accountOutcome(), bad as unknown as MobileV4UnitOutcome])
    const final = await drive(steps({ prover }))
    expect(final.phase).toBe("failed")
  })

  // A transient misreported as the only (empty) unit must not complete at amount 0.
  it("transient-only run terminalizes instead of completing at amount 0", async () => {
    const { prover } = unitProver([deposit("0xdead:1", { outcome: "empty", reason: "transient" })])
    const final = await drive(steps({ prover }))
    expect(final.phase).toBe("failed")
  })

  // R7 escape: at the bound the deposit converts to a named record residual and the run proceeds.
  it("deposit at MAX attempts → converts to residual, run completes done-with-residual", async () => {
    const { prover, broadcastOperations } = unitProver([
      accountOutcome({ amount: "100" }),
      deposit("0xdead:1", { outcome: "empty", reason: "transient" }),
    ])
    const start = { ...rec(), depositAttempts: { "0xdead:1": MAX_DEPOSIT_ATTEMPTS } }
    const final = await drive(steps({ prover, broadcastOperations }), start)
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("100")
    expect(final.residuals).toEqual([{ sipaAddress: "0xdead", reason: "max-attempts" }])
  })

  // Real timing: at enumeration a deposit is unclassified (noteCount counts it), classification
  // happens during the prove, and an all-masked round throws the realm's sentinel. The host
  // swallows it and reads the reason from the POST-proof outcomes.
  const SENTINEL = "v4 exit: no un-landed notes to prove — nothing to exit this round"

  it("prove-first: sentinel throw + post-proof transient increments the attempt", async () => {
    const prover = mockProver({
      enumerateFrozenNotes: async () => ({ noteCount: 1, totalAmount: "70" }),
      buildProof: async () => {
        throw new Error(SENTINEL)
      },
      unitOutcomes: async () => [deposit("0xdead:1", { outcome: "empty", reason: "transient" })],
    })
    const final = await drive(steps({ prover }))
    expect(final.phase).toBe("failed")
    expect(final.depositAttempts).toEqual({ "0xdead:1": 1 })
  })

  it("prove-first: sentinel throw + post-proof benign completes at amount 0", async () => {
    const prover = mockProver({
      enumerateFrozenNotes: async () => ({ noteCount: 1, totalAmount: "70" }),
      buildProof: async () => {
        throw new Error(SENTINEL)
      },
      unitOutcomes: async () => [
        deposit("0xdead:1", { outcome: "empty", reason: "already-claimed" }),
      ],
      withdrawalLanded: async () => true,
    })
    const final = await drive(steps({ prover }))
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("0")
  })

  it("prove-first: a non-sentinel build error terminalizes, not swallowed", async () => {
    const prover = mockProver({
      enumerateFrozenNotes: async () => ({ noteCount: 1, totalAmount: "70" }),
      buildProof: async () => {
        throw new Error("enclave connection refused")
      },
      unitOutcomes: async () => [accountOutcome()],
    })
    const final = await drive(steps({ prover }))
    expect(final.phase).toBe("failed")
  })

  // Deposit-only run proves during exiting (deposits fold into noteCount realm-side).
  it("deposit-only run proves and completes with the deposit amount", async () => {
    const markMigrated = vi.fn(async () => true)
    const { prover, buildProof, broadcastOperations } = unitProver([
      accountOutcome({ outcome: "empty", amount: "0" }),
      deposit("0xsipa:5"),
    ])
    const final = await drive(steps({ prover, broadcastOperations, markMigrated }))
    expect(final.phase).toBe("done")
    expect(final.amount).toBe("70")
    expect(buildProof).toHaveBeenCalled()
    expect(broadcastOperations).toHaveBeenCalledTimes(1)
    // R15 regression: deposit units have no row — only escrow units ever flip.
    expect(markMigrated).not.toHaveBeenCalled()
  })

  // Enumeration residuals (e.g. missing-message-secret) land on the record, visibly.
  it("enumeration residuals surface on the done record", async () => {
    const { prover, broadcastOperations } = unitProver([accountOutcome()])
    const s = steps({
      prover,
      broadcastOperations,
      getDepositCandidates: async () => ({
        residuals: [{ sipaAddress: "0xres", reason: "missing-message-secret" }],
      }),
    })
    const final = await drive(s)
    expect(final.phase).toBe("done")
    expect(final.residuals).toEqual([{ sipaAddress: "0xres", reason: "missing-message-secret" }])
  })

  // The bounded-attempts escape must be reachable from every phase that reads unit outcomes,
  // including `withdrawing`: a transient there patches the record so its attempt count moves.
  it("transient deposit at withdrawing counts the attempt and escapes at the bound", async () => {
    const { prover } = unitProver([
      accountOutcome({ landed: true }),
      deposit("0xdead:1", { outcome: "empty", reason: "transient" }),
    ])
    const s = steps({ prover })
    const resumed: MigrationRecord = {
      ...rec(),
      phase: "withdrawing",
      amount: "500",
      freezeBlock: 99,
    }
    let r = await drive(s, resumed)
    expect(r.phase).toBe("failed")
    expect(r.failedFrom).toBe("withdrawing")
    expect(r.depositAttempts).toEqual({ "0xdead:1": 1 })

    for (let n = 2; n <= MAX_DEPOSIT_ATTEMPTS; n++) {
      r = await drive(s, retryMigrationRecord(r))
      expect(r.phase).toBe("failed")
      expect(r.depositAttempts).toEqual({ "0xdead:1": n })
    }
    // At the bound the transient is escaped, so the landed account walks the record to done —
    // carrying a residual that names the written-off deposit. `buildExit` is the only other site
    // that writes residuals and it never runs again on this path, so without the reconcile
    // carrying it the record would reach done silently claiming full recovery.
    const escaped = await drive(s, retryMigrationRecord(r))
    expect(escaped.phase).toBe("done")
    expect(escaped.residuals).toEqual([{ sipaAddress: "0xdead", reason: "max-attempts" }])
    // Idempotent: the reconcile runs on every withdrawing pass, and attempt counts never reset.
    const again = await s.withdrawalLanded(escaped)
    expect(again).toMatchObject({
      residuals: [{ sipaAddress: "0xdead", reason: "max-attempts" }],
      depositAttempts: { "0xdead:1": MAX_DEPOSIT_ATTEMPTS },
    })
  })

  it("retry attempts a transient deposit before terminalizing the new failure", async () => {
    const staleNullifiers = ["0x" + "22".repeat(32)]
    const events: string[] = []
    let transient = true
    const nextExitPayload = vi.fn(async () => {
      events.push("clear-old-mask")
      transient = false
      events.push("build-attempt")
      transient = true
      return null
    })
    const broadcastOperations = vi.fn(defaultBroadcast)
    const prover = mockProver({
      unitOutcomes: async () => {
        events.push("reconcile")
        return [
          deposit("0xdead:1", {
            outcome: transient ? "empty" : "exited",
            reason: transient ? "transient" : undefined,
          }),
        ]
      },
      withdrawalLanded: async () => false,
      nullifiersSpent: async (nullifiers) => nullifiers === staleNullifiers,
      nextExitPayload,
    })
    const resumed: MigrationRecord = {
      ...rec(),
      phase: "withdrawing",
      amount: "70",
      freezeBlock: 99,
      depositAttempts: { "0xdead:1": 1 },
      operations: {
        account: {
          0: {
            operationId: OPERATION_ID,
            broadcastAtL2Block: 1234,
            nullifiers: staleNullifiers,
            state: "stale",
          },
        },
      },
    }

    const final = await drive(steps({ prover, broadcastOperations }), resumed)

    expect(nextExitPayload).toHaveBeenCalledTimes(1)
    expect(events).toEqual(["clear-old-mask", "build-attempt", "reconcile"])
    expect(broadcastOperations).not.toHaveBeenCalled()
    expect(final.phase).toBe("failed")
    expect(final.failedFrom).toBe("withdrawing")
    expect(final.depositAttempts).toEqual({ "0xdead:1": 2 })
  })

  // Resume at withdrawing with the deposit already landed: no re-submit, no flip, walks to done.
  it("landed deposit resume walks through withdrawing without re-submitting", async () => {
    const markMigrated = vi.fn(async () => true)
    const { prover, broadcastOperations } = unitProver([deposit("0xsipa:5", { landed: true })])
    const resumed: MigrationRecord = {
      ...rec(),
      phase: "withdrawing",
      amount: "70",
      freezeBlock: 99,
    }
    const final = await drive(steps({ prover, broadcastOperations, markMigrated }), resumed)
    expect(final.phase).toBe("done")
    expect(broadcastOperations).not.toHaveBeenCalled()
    expect(markMigrated).not.toHaveBeenCalled()
  })
})

describe("humanizeEscrowError", () => {
  it("rewrites a runtime escrow failure with the row's human label", async () => {
    const out = await humanizeEscrowError(
      "v4 exit: paylink 0x12345678…: parse failed",
      async () => "to bob ($25)",
    )
    expect(out).toBe(
      "Couldn't migrate the paylink to bob ($25). Tap retry to try again. (0x12345678…)",
    )
  })

  it("passes non-escrow errors and unknown rows through verbatim", async () => {
    expect(await humanizeEscrowError("rpc down", async () => "to bob")).toBe("rpc down")
    expect(await humanizeEscrowError("v4 exit: paylink 0x12345678…: boom", async () => null)).toBe(
      "v4 exit: paylink 0x12345678…: boom",
    )
    expect(await humanizeEscrowError("v4 exit: paylink 0x12345678…: boom", undefined)).toBe(
      "v4 exit: paylink 0x12345678…: boom",
    )
  })
})
