import { describe, expect, it, vi } from "vitest"
import { ApprovalNeededError, type MigrationSendGate, StalePlanError } from "@obsidion/sdk"
import {
  advanceMetadataMigration,
  newMetadataMigration,
} from "../../src/core/migration/metadataMigrationFlow"
import { fixture, RELAY, RELAY_AGAIN } from "./metadataMigrationFlowFixture"

describe("the user's own steps", () => {
  it("publishes nothing when cancelled during preparation", async () => {
    const { steps, drive, asked, stored } = fixture()
    const cancel = new AbortController()
    steps.prepare = vi.fn(async (signal) => {
      cancel.abort()
      signal!.throwIfAborted()
      return "signed-plan"
    })
    await drive({ start: true, signal: cancel.signal })
    expect(asked).toEqual([])
    expect(stored().phase).toBe("preparing")
    expect(stored().error).toBeUndefined()
  })

  it("publishes nothing when closed while a saved plan is rebuilt", async () => {
    const { steps, drive, asked, stored } = fixture()
    vi.mocked(steps.broadcast).mockRejectedValueOnce(new Error("node unreachable"))
    await drive({ start: true })
    const cancel = new AbortController()
    steps.ready = vi.fn(async () => {
      cancel.abort()
    })
    await drive({ start: true, signal: cancel.signal })
    expect(asked).toEqual([])
    expect(stored().phase).toBe("needsAttention")
  })

  it("submits nothing when closed while the account update is proven", async () => {
    const { steps, drive, stored } = fixture()
    const cancel = new AbortController()
    const submitted = vi.fn()
    steps.broadcast = vi.fn(async (_plan, onTxHash) => {
      cancel.abort()
      await onTxHash("proven-hash", { recordNonce: 4n, relay: RELAY })
      submitted()
    })
    await drive({ start: true, signal: cancel.signal })
    expect(submitted).not.toHaveBeenCalled()
    expect(stored().bootstrapTx).toBeUndefined()
    expect(stored().phase).not.toBe("needsAttention")
  })

  it("saves how many approvals preparing has collected, and waits before each next one", async () => {
    const { drive, steps, stored } = fixture()
    const seen: [number, number, unknown][] = []
    steps.prepare = vi.fn(async (_signal, onApproval) => {
      await onApproval!(0, 2)
      await onApproval!(1, 2)
      await onApproval!(2, 2)
      return "signed-plan"
    })
    await drive({
      start: true,
      beforeApproval: async (approved, total) => {
        seen.push([approved, total, stored().approvals])
      },
    })
    expect(seen).toEqual([
      [0, 2, { approved: 0, total: 2 }],
      [1, 2, { approved: 1, total: 2 }],
    ])
    expect(stored().approvals).toEqual({ approved: 2, total: 2 })
  })

  it("asks for no approval once beforeApproval rejects", async () => {
    const { drive, steps } = fixture()
    const sign = vi.fn()
    steps.prepare = vi.fn(async (_signal, onApproval) => {
      await onApproval!(0, 1)
      sign()
      return "signed-plan"
    })
    await drive({ start: true, beforeApproval: () => Promise.reject(new Error("Cancelled")) })
    expect(sign).not.toHaveBeenCalled()
  })

  it("saves what a start was quoted, and keeps it through later passes", async () => {
    const { drive, stored } = fixture()
    const summary = { fees: "1500000000000000000", approvals: 4 }
    await drive({ start: true, summary })
    await drive()
    await drive({ observeOnly: true, summary: { fees: "1", approvals: 1 } })
    expect(stored().summary).toEqual(summary)
  })

  it("checks the signed update again on a start until it was sent, and not after", async () => {
    const { drive, steps, observed, stored } = fixture()
    await drive({ start: true, prepareOnly: true })
    vi.mocked(steps.ready).mockImplementation(async (_plan, _signal, published) => {
      if (!published) throw new StalePlanError("changed")
    })
    await drive({ start: true })
    expect(stored()).toMatchObject({ phase: "needsAttention", stale: true })
    // The stale plan is prepared again and sent.
    await drive({ start: true })
    observed.bootstrapStatus = "included"
    await drive({ start: true })
    expect(stored().phase).toBe("awaitingMessages")
  })

  it.each([
    ["needsApproval", new ApprovalNeededError()],
    ["needsAttention", Object.assign(new Error("closed"), { name: "NotAllowedError" })],
  ] as const)("a prepare-only retry clears a %s stop once ready", async (phase, error) => {
    const f = fixture()
    vi.mocked(f.steps.ready).mockRejectedValueOnce(error)
    await f.drive({ start: true, prepareOnly: true })
    await f.drive({ start: true, prepareOnly: true })
    expect(f.stored()).toMatchObject({ phase, plan: "signed-plan" })
    await f.drive({ start: true, prepareOnly: true })
    expect(f.stored()).toMatchObject({ phase: "broadcasting", plan: "signed-plan" })
    expect(f.stored().error).toBeUndefined()
    // All preparation is saved before a queue authorizes any transaction.
    expect(f.asked).toEqual([])
  })
})

describe("a pass the user did not start", () => {
  it("names each step's operation, and sends nothing until the operation holds the saved hash", async () => {
    const { drive, steps, stored } = fixture()
    const held: string[] = []
    const sent = async (txHash: string) => {
      // The record holds the hash first; the step waits for the operation's save.
      expect(stored().bootstrapTx).toBe(txHash)
      await Promise.resolve()
      held.push(txHash)
    }
    await drive({ start: true, exclusive: (step) => step("op-step", sent) })
    expect(steps.broadcast).toHaveBeenCalledWith("signed-plan", expect.any(Function), "op-step")
    expect(held).toEqual(["update-hash"])
    const again = fixture()
    const halted = await again.drive({
      start: true,
      exclusive: (step) => step("op-step", async () => Promise.reject(new Error("not saved"))),
    })
    expect(halted.phase).toBe("needsAttention")
  })

  it("waits for the account update on L1 without reserving the prover", async () => {
    const { drive, observed } = fixture()
    await drive({ start: true })
    observed.bootstrapStatus = "included"
    let reserved = 0
    const exclusive: MigrationSendGate = (step) => {
      reserved++
      return step()
    }
    await drive({ promptless: true, exclusive })
    await drive({ promptless: true, exclusive })
    expect(reserved).toBe(0)
  })

  it("observes without preparing, signing or sending", async () => {
    const { drive, steps, observed, asked, stored } = fixture()
    await drive({ observeOnly: true })
    expect(steps.prepare).not.toHaveBeenCalled()
    await drive()
    observed.bootstrapStatus = "included"
    observed.metadataSettled = true
    observed.sent = true
    await drive({ observeOnly: true })
    expect(stored().phase).toBe("arriving")
    expect(asked).toEqual(["update:signed-plan", "due-refunds"])
  })

  it("ends where it stands when its observe stalls, and the next pass finishes the run", async () => {
    vi.useFakeTimers()
    try {
      const { drive, steps, observed, stored } = fixture()
      observed.fundsOnly = true
      observed.sent = true
      await drive()
      vi.mocked(steps.observe).mockReturnValueOnce(new Promise(() => {}))
      const stalled = drive({ observeOnly: true })
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await stalled
      expect(stored().phase).toBe("arriving")
      observed.complete = true
      await drive({ observeOnly: true })
      expect(stored().phase).toBe("done")
    } finally {
      vi.useRealTimers()
    }
  })

  it.each<[string, (f: ReturnType<typeof fixture>) => Promise<unknown>]>([
    ["with no plan to carry", async () => {}],
    [
      "rather than ask for the first account update",
      async (f) => {
        vi.mocked(f.steps.broadcast).mockRejectedValueOnce(new Error("node unavailable"))
        await f.drive({ start: true })
      },
    ],
    [
      "rather than prepare a stale plan again",
      async (f) => {
        vi.mocked(f.steps.broadcast).mockRejectedValueOnce(new StalePlanError("changed"))
        await f.drive({ start: true })
      },
    ],
  ])("stops for the user %s", async (_, before) => {
    const f = fixture()
    await before(f)
    await f.drive({ promptless: true })
    expect(f.stored().phase).toBe("needsApproval")
    expect(f.asked).toEqual([])
  })
})

describe("a run whose deployments changed", () => {
  it("waits for the user's start, sending nothing", async () => {
    const { steps, persist, asked, stored } = fixture()
    steps.binding = vi.fn(async () => "redeployed")
    const stopped = {
      ...newMetadataMigration("migration", "bound-deployments"),
      phase: "needsAttention" as const,
      stale: true,
      error: { code: "migration.stepUnfinished" as const, detail: "changed" },
    }
    await advanceMetadataMigration(stopped, steps, persist)
    expect(stored()).toMatchObject({ phase: "needsApproval", binding: "bound-deployments" })
    expect(asked).toEqual([])
  })

  it.each([
    ["before anything was sent", { prepareOnly: true }, undefined],
    ["after its account update was sent", {}, ["update-hash"]],
  ])("is prepared again on the user's start, %s", async (_when, first, previousSetupTxs) => {
    const { drive, steps, stored } = fixture()
    await drive({ start: true, ...first })
    steps.binding = vi.fn(async () => "redeployed")
    vi.mocked(steps.prepare).mockResolvedValueOnce("redeployed-plan")
    await drive({ start: true })
    expect(stored()).toMatchObject({
      binding: "redeployed",
      plan: "redeployed-plan",
      phase: "broadcasting",
      bootstrapTx: "update-hash",
    })
    expect(stored().previousSetupTxs).toEqual(previousSetupTxs)
  })

  // What the service reads of the earlier submissions decides.
  it.each([
    ["waits while they may still land", "waiting", { phase: "waiting" }, []],
    [
      "stops for a report when their fate is unknown",
      "unknown",
      { phase: "needsAttention", halt: "submission", haltedIn: "awaitingMessages" },
      [],
    ],
    ["is done once they finished the run", "complete", { phase: "done" }, []],
    ["asks again for a refund that is due", "repair", { phase: "arriving" }, ["repair"]],
    [
      "asks again for the account update from the one it saved",
      "update",
      { phase: "waiting", bootstrapTx: "update-again-hash", updateRelay: RELAY_AGAIN },
      ["update-again"],
    ],
  ] as const)("%s", async (_name, kind, outcome, more) => {
    const { drive, steps, observed, asked, stored } = fixture()
    await drive({ start: true })
    observed.bootstrapStatus = "included"
    await drive()
    steps.binding = vi.fn(async () => "redeployed")
    vi.mocked(steps.observeSubmitted).mockResolvedValue({ kind })
    await drive({ start: true })
    expect(stored()).toMatchObject({ ...outcome, binding: "bound-deployments" })
    expect(stored().halt).toBe(kind === "unknown" ? "submission" : undefined)
    expect(asked).toEqual(["update:signed-plan", ...more])
    expect(steps.prepare).toHaveBeenCalledTimes(1)
  })

  it("ends a pass whose submission check stalls where it stands", async () => {
    vi.useFakeTimers()
    try {
      const { drive, steps, stored } = fixture()
      await drive({ start: true })
      steps.binding = vi.fn(async () => "redeployed")
      vi.mocked(steps.observeSubmitted).mockReturnValueOnce(new Promise(() => {}))
      const stalled = drive({ start: true })
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await stalled
      expect(stored()).toMatchObject({ phase: "broadcasting", bootstrapTx: "update-hash" })
      expect(stored().error).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  // The source keeps each batch it sent, so funds on their way do not stop the run.
  it("is prepared again after it moved funds", async () => {
    const { drive, steps, observed, persist, asked, stored } = fixture()
    observed.fundsOnly = true
    steps.binding = vi.fn(async () => "redeployed")
    await persist({
      ...newMetadataMigration("migration", "bound-deployments"),
      phase: "needsAttention",
      plan: "signed-plan",
      fundsSent: true,
      stale: true,
      error: { code: "migration.stepUnfinished", detail: "changed" },
    })
    await drive()
    expect(stored()).toMatchObject({ phase: "needsApproval", binding: "bound-deployments" })
    expect(asked).toEqual([])
    vi.mocked(steps.prepare).mockResolvedValueOnce("redeployed-plan")
    await drive({ start: true })
    expect(stored()).toMatchObject({
      binding: "redeployed",
      plan: "redeployed-plan",
      phase: "recovering",
      fundsSent: true,
    })
    expect(asked).toEqual(["funds:redeployed-plan"])
  })
})
