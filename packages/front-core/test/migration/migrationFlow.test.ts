import { describe, expect, it } from "vitest"
import {
  advanceMigration,
  newMigrationRecord,
  type MigrationRecord,
  type MigrationSteps,
} from "../../src/index.js"

// Deterministic clock (advanceMigration takes an injected clock).
let t = 1000
const clock = () => (t += 1)

/** Recording fake steps; each returns landed=false unless overridden. */
function fakeSteps(over: Partial<MigrationSteps> = {}) {
  const calls: string[] = []
  const steps: MigrationSteps = {
    async buildExit() {
      calls.push("buildExit")
      return { amount: "800000", freezeBlock: 42 }
    },
    async withdrawalLanded() {
      calls.push("withdrawalLanded")
      return false
    },
    async submitWithdrawal(record) {
      calls.push("submitWithdrawal")
      // One operation per invocation; a broadcast unit is gated out of the next selection, so
      // the second call reports exhaustion and the machine moves on.
      if (record.operations?.account?.[0]) return { kind: "none-remaining" as const }
      return {
        kind: "broadcast-one" as const,
        unitKey: "account",
        batch: 0,
        entry: {
          operationId: "0xoperation",
          broadcastAtL2Block: 99,
          nullifiers: ["0xnullifier"],
          state: "broadcast" as const,
        },
      }
    },
    async reclaimed() {
      calls.push("reclaimed")
      return false
    },
    async reclaim() {
      calls.push("reclaim")
    },
    ...over,
  }
  return { steps, calls }
}

const persistTo = (sink: MigrationRecord[]): ((r: MigrationRecord) => Promise<void>) => async (r) => {
  sink.push(structuredClone(r))
}

describe("advanceMigration", () => {
  it("happy path: discovering → exiting → withdrawing → reclaiming → done", async () => {
    const { steps, calls } = fakeSteps()
    const saved: MigrationRecord[] = []
    const out = await advanceMigration(
      newMigrationRecord("m1", 4, clock()),
      steps,
      persistTo(saved),
      clock,
    )
    expect(out.phase).toBe("done")
    expect(out.amount).toBe("800000")
    expect(out.freezeBlock).toBe(42)
    expect(out.operations?.account?.[0]?.operationId).toBe("0xoperation")
    expect(out.endTime).toBeGreaterThan(0)
    expect(calls).toEqual([
      "buildExit",
      "withdrawalLanded",
      "submitWithdrawal",
      "withdrawalLanded",
      "submitWithdrawal",
      "reclaimed",
      "reclaim",
    ])
    // Each transition persisted, plus one in-place save per broadcast: an entry must be durable
    // before the next operation goes out, or a later throw would discard a live operation's
    // record and the retry would rebroadcast it.
    expect(saved.map((r) => r.phase)).toEqual([
      "exiting",
      "withdrawing",
      "withdrawing",
      "reclaiming",
      "done",
    ])
  })

  it("resume after a kill at reclaiming: does NOT re-exit or re-withdraw", async () => {
    // Persisted state as if the app died after the withdrawal landed.
    const resumed: MigrationRecord = {
      localId: "m2",
      rollupVersion: 4,
      phase: "reclaiming",
      amount: "800000",
      freezeBlock: 42,
      exitTxRef: "0xwithdrawtx",
      startTime: 1,
      phaseEnteredAt: 2,
    }
    const { steps, calls } = fakeSteps()
    const out = await advanceMigration(resumed, steps, persistTo([]), clock)
    expect(out.phase).toBe("done")
    expect(calls).not.toContain("buildExit")
    expect(calls).not.toContain("submitWithdrawal")
    expect(calls).toEqual(["reclaimed", "reclaim"])
  })

  it("reconcile guard: a withdrawal already landed on chain is never re-submitted", async () => {
    const atWithdraw: MigrationRecord = {
      localId: "m3",
      rollupVersion: 4,
      phase: "withdrawing",
      amount: "800000",
      freezeBlock: 42,
      exitTxRef: "0xbroadcast",
      startTime: 1,
      phaseEnteredAt: 2,
    }
    const { steps, calls } = fakeSteps({
      async withdrawalLanded() {
        return true // already on chain
      },
    })
    const out = await advanceMigration(atWithdraw, steps, persistTo([]), clock)
    expect(out.phase).toBe("done")
    // submit skipped because the reconcile said it already landed
    expect(calls).not.toContain("submitWithdrawal")
  })

  it("reclaim already done on chain is not re-run", async () => {
    const { steps, calls } = fakeSteps({ async reclaimed() {
      return true
    } })
    const out = await advanceMigration(newMigrationRecord("m4", 4, clock()), steps, persistTo([]), clock)
    expect(out.phase).toBe("done")
    expect(calls).not.toContain("reclaim")
  })

  it("a throwing step terminalizes to failed with the message; no later steps run", async () => {
    const { steps, calls } = fakeSteps({ async submitWithdrawal(): Promise<{ exitTxRef: string }> {
      throw new Error("L1 revert")
    } })
    const saved: MigrationRecord[] = []
    const out = await advanceMigration(newMigrationRecord("m5", 4, clock()), steps, persistTo(saved), clock)
    expect(out.phase).toBe("failed")
    expect(out.error).toBe("L1 revert")
    expect(calls).not.toContain("reclaim")
    // failed is persisted with an endTime stamp
    expect(saved.at(-1)?.phase).toBe("failed")
    expect(saved.at(-1)?.endTime).toBeGreaterThan(0)
  })

  it("KTD3: the persisted record never carries portal / recipient / L1 asset", async () => {
    const { steps } = fakeSteps()
    const saved: MigrationRecord[] = []
    await advanceMigration(newMigrationRecord("m6", 4, clock()), steps, persistTo(saved), clock)
    for (const r of saved) {
      const keys = Object.keys(r)
      expect(keys).not.toContain("portalAddress")
      expect(keys).not.toContain("recipient")
      expect(keys).not.toContain("l1Recipient")
      expect(keys).not.toContain("erc20Address")
    }
  })
})
