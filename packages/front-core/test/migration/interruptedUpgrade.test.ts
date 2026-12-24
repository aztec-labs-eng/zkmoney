import { describe, expect, it, vi } from "vitest"
import type { AccountUpdateRelay } from "@obsidion/sdk"
import { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"
import type {
  MetadataMigrationRecord,
  MetadataMigrationSteps,
} from "../../src/core/migration/metadataMigrationFlow"
import { hardHalt } from "../../src/core/migration/runMetadataMigration"

const RELAY: AccountUpdateRelay = {
  requestId: `0x${"01".repeat(32)}`,
  deadline: 1_800_000_000,
  attempt: 0,
  recordUpdate: "signed-update",
}

/** A run a closed tab left, whose saved plan no controller holds. */
function savedRun(saved: Partial<MetadataMigrationRecord>) {
  let raw = JSON.stringify({
    id: "upgrade",
    phase: "needsAttention",
    binding: "current",
    plan: "unreadable saved plan",
    ...saved,
  })
  const storage = {
    getItem: async () => raw,
    setItem: async (_key: string, value: string) => {
      raw = value
    },
  }
  const steps = {
    binding: vi.fn(async () => "current"),
    prepare: vi.fn(async () => "fresh-plan"),
    ready: vi.fn(async () => {
      throw new Error("restored old plan")
    }),
    observe: vi.fn(async () => {
      throw new Error("observed through old plan")
    }),
    observeSubmitted: vi.fn<MetadataMigrationSteps["observeSubmitted"]>(),
    repairSubmitted: vi.fn<MetadataMigrationSteps["repairSubmitted"]>(),
    broadcast: vi.fn(),
    rebroadcast: vi.fn<MetadataMigrationSteps["rebroadcast"]>(),
    recoverRemaining: vi.fn(),
  } satisfies MetadataMigrationSteps
  const controller = new MetadataMigrationController(storage, steps, "upgrade")
  return { controller, steps, read: () => JSON.parse(raw) as MetadataMigrationRecord }
}

describe("reopening an interrupted upgrade", () => {
  it("prepares unsent work from scratch only on a user's start", async () => {
    const { controller, steps } = savedRun({})
    expect(await controller.advance(false, undefined, { observeOnly: true })).toMatchObject({
      phase: "needsApproval",
    })
    expect(steps.prepare).not.toHaveBeenCalled()
    expect(await controller.advance(true, undefined, { prepareOnly: true })).toMatchObject({
      phase: "broadcasting",
      plan: "fresh-plan",
    })
    expect(steps.observeSubmitted).not.toHaveBeenCalled()
    expect(steps.ready).not.toHaveBeenCalled()
  })

  it("follows a submitted refund to settlement without executing the old plan", async () => {
    const { controller, steps, read } = savedRun({ fundsSent: true, halt: "account" })
    steps.observeSubmitted.mockResolvedValueOnce({ kind: "waiting" }).mockResolvedValueOnce({
      kind: "complete",
    })
    const observe = () => controller.advance(false, undefined, { observeOnly: true })
    expect(await observe()).toMatchObject({ fundsSent: true, phase: "waiting" })
    expect(await observe()).toMatchObject({ phase: "done" })
    steps.observeSubmitted.mockRejectedValueOnce(new Error("node unavailable after settlement"))
    expect(await observe()).toMatchObject({ phase: "done" })
    expect(read().fundsSent).toBe(true)
    expect(steps.binding).not.toHaveBeenCalled()
    expect(steps.observe).not.toHaveBeenCalled()
    expect(steps.broadcast).not.toHaveBeenCalled()
    expect(steps.recoverRemaining).not.toHaveBeenCalled()
  })

  it("does not treat a send attempt without conclusive evidence as a fresh start", async () => {
    const { controller, steps, read } = savedRun({ fundsSent: true })
    steps.observeSubmitted.mockResolvedValue({ kind: "unknown" })
    const result = await controller.advance(true)
    expect(hardHalt(result)).toBe(true)
    expect(read()).toMatchObject({ phase: "needsAttention", fundsSent: true })
    expect(steps.prepare).not.toHaveBeenCalled()
    expect(steps.recoverRemaining).not.toHaveBeenCalled()
  })

  it("asks again for an account update no relayer ran, on a reopen that only observes", async () => {
    const { controller, steps, read } = savedRun({ bootstrapTx: "original", updateRelay: RELAY })
    const again = { ...RELAY, requestId: `0x${"02".repeat(32)}` as const, attempt: 1 }
    steps.observeSubmitted.mockResolvedValue({ kind: "update" })
    steps.rebroadcast.mockImplementation(async (sent, onHash) =>
      onHash("replacement", {
        recordNonce: 4n,
        relay: { ...again, recordUpdate: sent.recordUpdate },
      }),
    )
    await controller.advance(false, undefined, { observeOnly: true })
    expect(read()).toMatchObject({
      phase: "waiting",
      bootstrapTx: "replacement",
      updateRelay: again,
    })
    expect(steps.prepare).not.toHaveBeenCalled()
    expect(steps.broadcast).not.toHaveBeenCalled()
  })

  it("keeps the hash of a concluded setup while planning the outstanding work", async () => {
    const { controller, steps, read } = savedRun({ bootstrapTx: "setup-tx" })
    steps.observeSubmitted.mockResolvedValue({ kind: "replan" })
    await controller.advance(false, undefined, { observeOnly: true })
    expect(read()).toMatchObject({ phase: "needsApproval", bootstrapTx: "setup-tx" })
    expect(steps.prepare).not.toHaveBeenCalled()
    expect(await controller.advance(true, undefined, { prepareOnly: true })).toMatchObject({
      plan: "fresh-plan",
    })
    expect(read().previousSetupTxs).toEqual(["setup-tx"])
    expect(read().plan).toBeUndefined()
    expect(read().bootstrapTx).toBeUndefined()
    expect(steps.broadcast).not.toHaveBeenCalled()
  })

  it("discards an explicitly stopped attempt even if the same controller is reused", async () => {
    const { controller, steps, read } = savedRun({})
    const stop = new AbortController()
    await controller.advance(true, stop.signal, { prepareOnly: true })
    expect(controller.getSnapshot()?.plan).toBe("fresh-plan")
    expect(read().plan).toBeUndefined()
    stop.abort()
    steps.prepare.mockResolvedValueOnce("replacement")
    expect(await controller.advance(true, undefined, { prepareOnly: true })).toMatchObject({
      plan: "replacement",
    })
    expect(steps.ready).not.toHaveBeenCalled()
  })
})
