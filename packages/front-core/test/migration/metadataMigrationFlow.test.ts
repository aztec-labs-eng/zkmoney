import { describe, expect, it, vi } from "vitest"
import { ApprovalNeededError, MigrationHaltedError, StalePlanError } from "@obsidion/sdk"
import type { MigrationSendGate } from "@obsidion/sdk"
import type { MetadataMigrationObservation } from "../../src/core/migration/metadataMigrationFlow"
import { hardHalt } from "../../src/core/migration/runMetadataMigration"
import { fixture, railRefuses, RELAY, RELAY_AGAIN } from "./metadataMigrationFlowFixture"

describe("a run that updates the account", () => {
  it("asks for the update, follows it to L1, and then sends the funds", async () => {
    const { drive, observed, asked, stored, steps } = fixture()
    await drive()
    expect(stored()).toMatchObject({
      phase: "broadcasting",
      bootstrapTx: "update-hash",
      recordNonce: "4",
      updateRelay: RELAY,
    })
    await drive() // A restart while the submission's result is unknown.
    observed.bootstrapStatus = "included"
    await drive()
    expect(stored().phase).toBe("awaitingMessages")
    expect(asked).toEqual(["update:signed-plan"])
    observed.metadataSettled = true
    await drive()
    expect(stored().phase).toBe("recovering")
    observed.complete = true
    await drive()
    expect(stored().phase).toBe("done")
    expect(asked).toEqual(["update:signed-plan", "funds:signed-plan"])
    expect(steps.prepare).toHaveBeenCalledTimes(1)
  })

  it("sends the funds at once when the destination record is already current", async () => {
    const { drive, observed, asked, stored } = fixture()
    observed.metadataSettled = true
    await drive()
    expect(asked).toEqual(["funds:signed-plan"])
    expect(stored().phase).toBe("recovering")
  })

  it("is not done while its record update has not reached the destination", async () => {
    const { drive, observed, stored } = fixture()
    await drive()
    observed.bootstrapStatus = "included"
    observed.complete = true // No funds left on the source is not evidence of completion.
    await drive()
    expect(stored().phase).toBe("awaitingMessages")
  })

  it("does not ask again for a submission whose RPC response was lost", async () => {
    const { steps, drive, asked, stored } = fixture()
    steps.broadcast = vi.fn(async (_plan, onTxHash) => {
      await onTxHash("possibly-submitted", { recordNonce: 4n, relay: RELAY })
      throw new Error("connection lost")
    })
    await drive()
    await drive()
    expect(steps.broadcast).toHaveBeenCalledTimes(1)
    expect(asked).toEqual([])
    expect(stored()).toMatchObject({ phase: "broadcasting", bootstrapTx: "possibly-submitted" })
  })

  it.each<[string, Partial<MetadataMigrationObservation>, object]>([
    ["whose transaction was dropped", { bootstrapStatus: "dropped" }, {}],
    [
      "whose request expired unrun, without the user",
      { bootstrapStatus: "included", updateExpired: true },
      { promptless: true },
    ],
    [
      "whose request expired unrun, from a pass that only observes",
      { bootstrapStatus: "included", updateExpired: true },
      { observeOnly: true },
    ],
  ])("asks again for an update %s, from the one it saved", async (_, seen, pass) => {
    const { drive, observed, asked, stored, steps } = fixture()
    await drive({ start: true })
    Object.assign(observed, seen)

    await drive(pass)

    expect(asked).toEqual(["update:signed-plan", "update-again"])
    expect(steps.rebroadcast).toHaveBeenCalledWith(RELAY, expect.any(Function), undefined)
    expect(stored()).toMatchObject({
      phase: "broadcasting",
      plan: "signed-plan",
      bootstrapTx: "update-again-hash",
      updateRelay: RELAY_AGAIN,
    })
    expect(steps.prepare).toHaveBeenCalledTimes(1)
  })

  it.each<[string, (f: ReturnType<typeof fixture>) => void]>([
    [
      "its transaction reverted",
      (f) => {
        f.observed.bootstrapStatus = "reverted"
      },
    ],
    [
      "no relayer ran any of its requests",
      (f) => {
        f.steps.observe = vi.fn(async () => {
          throw new MigrationHaltedError("reverted", "No relayer ran the upgrade's account update")
        })
      },
    ],
  ])("stops for a report when %s", async (_, happen) => {
    const f = fixture()
    await f.drive()
    happen(f)
    await f.drive()
    await f.drive()
    expect(f.stored()).toMatchObject({
      phase: "needsAttention",
      halt: "reverted",
      haltedIn: "broadcasting",
    })
    expect(hardHalt(f.stored())).toBe(true)
    expect(f.asked).toEqual(["update:signed-plan"])
  })

  it("prepares a stale unpublished plan again on the next attempt", async () => {
    const { steps, drive, stored } = fixture()
    vi.mocked(steps.broadcast).mockRejectedValueOnce(new StalePlanError("Destination changed"))
    await drive()
    expect(stored()).toMatchObject({ phase: "needsAttention", plan: "signed-plan", stale: true })
    expect(stored().bootstrapTx).toBeUndefined()
    await drive()
    expect(steps.prepare).toHaveBeenCalledTimes(2)
    expect(stored().bootstrapTx).toBe("update-hash")
  })

  it("keeps an unpublished plan through any other stop and rebuilds it on the user's next start", async () => {
    const { steps, drive, stored } = fixture()
    const cause = "node unreachable"
    vi.mocked(steps.broadcast).mockRejectedValueOnce(new Error(cause))
    await drive({ start: true })
    expect(stored()).toMatchObject({ phase: "needsAttention", plan: "signed-plan" })
    expect(stored().error).toEqual({ code: "migration.stepUnfinished", detail: cause })
    expect(stored().stale).toBeUndefined()
    await drive({ start: true })
    expect(steps.prepare).toHaveBeenCalledTimes(1)
    expect(steps.ready).toHaveBeenCalledWith("signed-plan", undefined, false, expect.any(Function))
    expect(stored().bootstrapTx).toBe("update-hash")
  })

  it("rebuilds a saved plan only on the user's own start", async () => {
    const { steps, drive, asked } = fixture()
    vi.mocked(steps.broadcast).mockRejectedValueOnce(new Error("node unreachable"))
    await drive({ start: true })
    await drive()
    expect(steps.ready).not.toHaveBeenCalled()
    expect(asked).toEqual(["update:signed-plan"])
  })

  it("signs a replacement on the user's start once a dropped update can no longer run", async () => {
    const { drive, observed, steps, asked, stored } = fixture()
    await drive()
    observed.bootstrapStatus = "dropped"
    vi.mocked(steps.rebroadcast).mockRejectedValueOnce(new StalePlanError("changed"))
    await drive()
    expect(stored()).toMatchObject({ phase: "needsAttention", stale: true, plan: "signed-plan" })
    await drive()
    expect(stored().phase).toBe("needsApproval")
    vi.mocked(steps.prepare).mockResolvedValueOnce("replacement-plan")
    await drive({ start: true })
    expect(asked).toEqual(["update:signed-plan", "update:replacement-plan"])
    expect(stored()).toMatchObject({ plan: "replacement-plan", bootstrapTx: "update-hash" })
    expect(stored().stale).toBeUndefined()
  })

  it("keeps a stale plan's dropped update until a replacement is saved", async () => {
    const { drive, observed, steps, asked, stored } = fixture()
    await drive()
    observed.bootstrapStatus = "dropped"
    vi.mocked(steps.rebroadcast).mockRejectedValueOnce(new StalePlanError("changed"))
    await drive()
    // The first update lands while its replacement is prepared.
    vi.mocked(steps.prepare).mockImplementationOnce(async () => {
      observed.bootstrapStatus = "included"
      throw new Error("The destination record changed")
    })
    await drive({ start: true })
    expect(stored()).toMatchObject({ plan: "signed-plan", bootstrapTx: "update-hash", stale: true })
    await drive({ start: true })
    expect(stored().phase).toBe("awaitingMessages")
    expect(asked).toEqual(["update:signed-plan"])
  })
})

describe("a run that moves only funds", () => {
  it("sends them without waiting for the account update", async () => {
    const { drive, observed, asked, stored } = fixture()
    observed.fundsOnly = true
    await drive({ start: true })
    expect(asked).toEqual(["funds:signed-plan"])
    expect(stored().phase).toBe("recovering")
    observed.sent = true
    await drive()
    expect(stored().phase).toBe("arriving")
    observed.complete = true
    await drive()
    expect(stored().phase).toBe("done")
  })

  it("records that funds may have left the source once a funds send starts", async () => {
    const { drive, steps, observed, stored } = fixture()
    observed.fundsOnly = true
    await drive()
    expect(stored().fundsSent).toBeUndefined()
    const lost = new Error("receipt lost")
    let failure: unknown
    vi.mocked(steps.recoverRemaining).mockImplementationOnce(async (_plan, _signal, gate) => {
      await gate!(async () => {
        throw lost
      }).catch((error: unknown) => {
        failure = error
      })
    })
    await drive()
    expect(failure).toBe(lost)
    expect(stored().fundsSent).toBe(true)
  })

  it("recovers funds that reach the source after the migration completed", async () => {
    const { drive, observed, asked, stored, steps } = fixture()
    observed.fundsOnly = true
    observed.complete = true
    await drive()
    expect(stored().phase).toBe("done")
    observed.complete = false
    await drive()
    expect(asked).toEqual(["funds:signed-plan"])
    expect(stored().phase).toBe("recovering")
    expect(steps.prepare).toHaveBeenCalledOnce()
  })

  it("stops for the user's approval instead of prompting from a background pass", async () => {
    const { drive, steps, observed, stored } = fixture()
    observed.fundsOnly = true
    steps.recoverRemaining = vi.fn(async () => {
      throw new ApprovalNeededError()
    })
    await drive()
    expect(stored()).toMatchObject({ phase: "needsApproval", plan: "signed-plan" })
    expect(stored().error).toMatchObject({ code: "migration.stepUnfinished" })
  })

  it("asks only for what is due from a pass that observes, each send in its turn", async () => {
    const { drive, steps, observed, asked } = fixture()
    observed.fundsOnly = true
    const turns: (string | undefined)[] = []
    const send = async (gate?: MigrationSendGate) => {
      await gate!(async (operationId) => void turns.push(operationId))
    }
    steps.recoverRemaining = vi.fn(async (_plan, _signal, gate) => send(gate))
    steps.reconcileRemaining = vi.fn(async (_plan, _signal, gate) => {
      asked.push("due-refunds")
      await send(gate)
    })
    let ids = 0
    const exclusive: MigrationSendGate = (step) => step(`op-${++ids}`)
    await drive({ start: true, exclusive })
    await drive({ observeOnly: true, exclusive })
    expect(asked).toEqual(["due-refunds"])
    expect(turns).toEqual(["op-1", "op-2"])
  })

  it("never starts a funds send that was cancelled while it waited its turn", async () => {
    const { drive, steps, observed } = fixture()
    observed.fundsOnly = true
    const cancel = new AbortController()
    const sent = vi.fn()
    steps.reconcileRemaining = vi.fn(async (_plan, _signal, gate) => {
      await gate!(async () => sent())
    })
    await drive({ start: true })
    await drive({
      observeOnly: true,
      signal: cancel.signal,
      exclusive: (step) => {
        cancel.abort()
        return step()
      },
    })
    expect(sent).not.toHaveBeenCalled()
  })
})

describe("a run the rail refuses to pay for now", () => {
  it("waits with the rail's reason for its funds, and goes on once it pays", async () => {
    const { drive, steps, observed, stored, persist } = fixture()
    observed.fundsOnly = true
    vi.mocked(steps.recoverRemaining).mockRejectedValue(railRefuses())
    await drive()
    expect(stored()).toMatchObject({ phase: "waiting", waitReason: ["sponsorship.feesTooHigh"] })
    expect(stored().error).toBeUndefined()
    // Each pass keeps the reason: the run does not read as sending between them.
    persist.mockClear()
    await drive({ promptless: true })
    expect(persist.mock.calls.map(([record]) => record.phase)).not.toContain("recovering")
    expect(stored()).toMatchObject({ phase: "waiting", waitReason: ["sponsorship.feesTooHigh"] })
    vi.mocked(steps.recoverRemaining).mockResolvedValue(undefined)
    await drive({ promptless: true })
    expect(stored().phase).toBe("recovering")
    expect(stored().waitReason).toBeUndefined()
  })

  it("waits for its account update, and asks for it without the user once the rail pays", async () => {
    const { drive, steps, asked, stored } = fixture()
    vi.mocked(steps.broadcast).mockRejectedValueOnce(railRefuses())
    await drive({ start: true })
    expect(stored()).toMatchObject({ phase: "waiting", waitReason: ["sponsorship.feesTooHigh"] })
    expect(stored().bootstrapTx).toBeUndefined()

    await drive({ promptless: true })

    expect(asked).toEqual(["update:signed-plan"])
    expect(stored()).toMatchObject({ phase: "broadcasting", bootstrapTx: "update-hash" })
    expect(stored().waitReason).toBeUndefined()
  })

  it("waits for a due refund from a pass that observes", async () => {
    const { drive, steps, observed, stored } = fixture()
    observed.fundsOnly = true
    observed.sent = true
    await drive({ start: true })
    vi.mocked(steps.reconcileRemaining!).mockRejectedValueOnce(railRefuses())
    await drive({ observeOnly: true })
    expect(stored()).toMatchObject({ phase: "waiting", waitReason: ["sponsorship.feesTooHigh"] })
    await drive({ observeOnly: true })
    expect(stored().phase).toBe("arriving")
    expect(stored().waitReason).toBeUndefined()
  })
})
