import { describe, expect, it, vi } from "vitest"
import { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"
import type {
  MetadataMigrationRecord,
  MetadataMigrationSteps,
} from "../../src/core/migration/metadataMigrationFlow"
import { hardHalt } from "../../src/core/migration/runMetadataMigration"

function savedRun(saved: Partial<MetadataMigrationRecord>) {
  let raw = JSON.stringify({
    id: "upgrade",
    phase: "needsAttention",
    binding: "current",
    allowance: "unknown",
    plan: "unreadable saved plan",
    draft: "unreadable draft",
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
    prepare: vi.fn(async (draft) => {
      if (draft) throw new Error("used old draft")
      return "fresh plan"
    }),
    ready: vi.fn(async () => {
      throw new Error("restored old plan")
    }),
    observe: vi.fn(async () => {
      throw new Error("observed through old plan")
    }),
    observeSubmitted: vi.fn<MetadataMigrationSteps["observeSubmitted"]>(),
    subscribeSubmitted: vi.fn<MetadataMigrationSteps["subscribeSubmitted"]>(),
    repairSubmitted: vi.fn<MetadataMigrationSteps["repairSubmitted"]>(),
    subscribe: vi.fn(),
    broadcast: vi.fn(),
    recoverRemaining: vi.fn(),
  } satisfies MetadataMigrationSteps
  const controller = new MetadataMigrationController(storage, steps, "upgrade")
  return { controller, steps, read: () => JSON.parse(raw) as MetadataMigrationRecord }
}

describe("reopening an interrupted upgrade", () => {
  it.each(["current", "an old controller", "a different fingerprint format"])(
    "prepares unsent work from scratch only on a user's start (%s)",
    async (binding) => {
      const { controller, steps } = savedRun({ binding })
      expect(await controller.advance(false, undefined, { observeOnly: true })).toMatchObject({
        phase: "needsApproval",
      })
      expect(steps.prepare).not.toHaveBeenCalled()
      expect(await controller.advance(true, undefined, { prepareOnly: true })).toMatchObject({
        phase: "broadcasting",
        plan: "fresh plan",
      })
      expect(steps.observeSubmitted).not.toHaveBeenCalled()
      expect(steps.ready).not.toHaveBeenCalled()
    },
  )

  it.each([
    { binding: "an old controller", bootstrapTx: "original setup" },
    { binding: "a different fingerprint format", fundsSent: true },
    { binding: "current", fundsSent: true },
  ])(
    "follows the original submission to settlement without executing the old plan (%j)",
    async (facts) => {
      const { controller, steps, read } = savedRun({ ...facts, halt: "account" })
      steps.observeSubmitted.mockResolvedValueOnce({ kind: "waiting" }).mockResolvedValueOnce({
        kind: "complete",
      })
      const observe = () => controller.advance(false, undefined, { observeOnly: true })
      expect(await observe()).toMatchObject({ ...facts, phase: "waiting" })
      expect(await observe()).toMatchObject({ phase: "done" })
      expect(read()).toMatchObject(facts)
      expect(steps.binding).not.toHaveBeenCalled()
      expect(steps.observe).not.toHaveBeenCalled()
      expect(steps.broadcast).not.toHaveBeenCalled()
      expect(steps.recoverRemaining).not.toHaveBeenCalled()
    },
  )

  it("does not treat a send attempt without conclusive evidence as a fresh start", async () => {
    const { controller, steps, read } = savedRun({ fundsSent: true })
    steps.observeSubmitted.mockResolvedValue({ kind: "unknown" })
    const result = await controller.advance(true)
    expect(hardHalt(result)).toBe(true)
    expect(read()).toMatchObject({ phase: "needsAttention", fundsSent: true })
    expect(steps.prepare).not.toHaveBeenCalled()
    expect(steps.recoverRemaining).not.toHaveBeenCalled()
  })

  it("can finish a definitively failed subscription on an observe-only reopen", async () => {
    const { controller, steps, read } = savedRun({ subscriptionTx: "original subscription" })
    steps.observeSubmitted.mockResolvedValue({ kind: "subscribe" })
    steps.subscribeSubmitted.mockImplementation(async (onHash) => onHash("replacement"))
    await controller.advance(false, undefined, { observeOnly: true })
    expect(read()).toMatchObject({ phase: "waiting", subscriptionTx: "replacement" })
    expect(steps.broadcast).not.toHaveBeenCalled()
  })

  it("keeps the hash of a concluded setup while planning the outstanding work", async () => {
    const { controller, steps, read } = savedRun({ bootstrapTx: "previous setup" })
    steps.observeSubmitted.mockResolvedValue({ kind: "replan" })
    await controller.advance(false, undefined, { observeOnly: true })
    expect(read()).toMatchObject({ phase: "needsApproval", bootstrapTx: "previous setup" })
    expect(steps.prepare).not.toHaveBeenCalled()
    expect(await controller.advance(true, undefined, { prepareOnly: true })).toMatchObject({
      plan: "fresh plan",
    })
    expect(read().previousSetupTxs).toEqual(["previous setup"])
    expect(read().plan).toBeUndefined()
    expect(read().bootstrapTx).toBeUndefined()
    expect(steps.broadcast).not.toHaveBeenCalled()
  })

  it("discards an explicitly stopped attempt even if the same controller is reused", async () => {
    const { controller, steps, read } = savedRun({})
    const stop = new AbortController()
    await controller.advance(true, stop.signal, { prepareOnly: true })
    expect(controller.getSnapshot()?.plan).toBe("fresh plan")
    expect(read().plan).toBeUndefined()
    stop.abort()
    steps.prepare.mockResolvedValueOnce("replacement")
    expect(await controller.advance(true, undefined, { prepareOnly: true })).toMatchObject({
      plan: "replacement",
    })
    expect(steps.ready).not.toHaveBeenCalled()
  })
})
