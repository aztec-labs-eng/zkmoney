import { TxRejectedError, type AccountUpdateRelay } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"
import { ApprovalGate } from "../../src/core/migration/savedApprovals"
import type {
  MetadataMigrationObservation,
  MetadataMigrationSteps,
} from "../../src/core/migration/metadataMigrationFlow"
import type { StorageLock } from "../../src/core/storages/adapter"

const RELAY: AccountUpdateRelay = {
  requestId: `0x${"01".repeat(32)}`,
  deadline: 1_800_000_000,
  attempt: 0,
  recordUpdate: "signed-update",
}
/** An account update that no relayer has run yet. */
const UNSETTLED: MetadataMigrationObservation = {
  metadataSettled: false,
  updateExpired: false,
  fundsOnly: false,
  sent: false,
  complete: false,
}

function fixture() {
  let raw: string | null = null
  const storage = {
    getItem: vi.fn(async () => raw),
    setItem: vi.fn(async (_key: string, next: string) => {
      raw = next
    }),
  }
  const steps: MetadataMigrationSteps = {
    binding: async () => "account-and-deployments",
    prepare: vi.fn(async () => "signed-plan"),
    ready: vi.fn(async () => {}),
    observeSubmitted: async () => ({ kind: "waiting" }),
    repairSubmitted: vi.fn(),
    observe: async () => UNSETTLED,
    broadcast: vi.fn(async (_plan, onTxHash) => {
      await onTxHash("tx-hash", { recordNonce: 0n, relay: RELAY })
    }),
    rebroadcast: vi.fn(),
    recoverRemaining: vi.fn(),
  }
  let tail: Promise<unknown> = Promise.resolve()
  const lock: StorageLock = (fn) => {
    const next = tail.then(fn)
    tail = Promise.allSettled([next])
    return next
  }
  const make = () => new MetadataMigrationController(storage, steps, "migration", lock)
  return { storage, steps, make }
}

describe("MetadataMigrationController durability", () => {
  it("does not let a passive scan revoke another controller's prepared send", async () => {
    const { make, steps } = fixture()
    const owner = make()
    await owner.advance(true, undefined, { prepareOnly: true })
    await make().advance(false, undefined, { promptless: true })
    expect(await owner.advance()).toMatchObject({ bootstrapTx: "tx-hash" })
    expect(steps.prepare).toHaveBeenCalledTimes(1)
    expect(steps.broadcast).toHaveBeenCalledTimes(1)
  })

  it("reloads without signing and does not rebroadcast a saved hash", async () => {
    const { make, steps } = fixture()
    await make().advance(true)
    const restarted = make()
    await restarted.load()
    expect(restarted.getSnapshot()?.bootstrapTx).toBe("tx-hash")
    expect(steps.prepare).toHaveBeenCalledTimes(1)
    await restarted.advance()
    expect(steps.broadcast).toHaveBeenCalledTimes(1)
  })

  it.each(["Existing nullifier", "Invalid proof"])(
    "keeps watching the saved setup after a matching %s refusal",
    async (reason) => {
      const { make, steps } = fixture()
      const hash = "tx-hash"
      const broadcast = vi.fn<MetadataMigrationSteps["broadcast"]>(async (_plan, saveHash) => {
        await saveHash(hash, { recordNonce: 0n, relay: RELAY })
        throw new TxRejectedError(hash, new Error(`Invalid tx: ${reason}`), [reason])
      })
      steps.broadcast = broadcast
      await make().advance(true)
      const reopened = make()
      expect(await reopened.advance(true)).toMatchObject({ phase: "waiting", bootstrapTx: hash })
      expect(broadcast).toHaveBeenCalledTimes(1)
    },
  )

  it("loads an earlier version's words as codes, and its next save keeps the codes", async () => {
    const { make, storage } = fixture()
    const cause = "relayer down"
    const waitReason = "Moves are paused. Try again later."
    await storage.setItem(
      "migration",
      JSON.stringify({
        id: "migration",
        binding: "account-and-deployments",
        phase: "waiting",
        allowance: "unknown",
        plan: "signed-plan",
        error: cause,
        waitReason,
      }),
    )
    const restarted = make()
    await restarted.load()
    expect(restarted.getSnapshot()).toMatchObject({
      error: { code: "migration.stepUnfinished", detail: cause },
      waitReason: ["migration.subsidyPaused"],
    })
    await restarted.advance()
    expect(JSON.parse((await storage.getItem())!)).toMatchObject({
      waitReason: ["migration.subsidyPaused"],
    })
  })

  it("serializes two contexts and re-reads storage inside the shared lock", async () => {
    const { make, steps } = fixture()
    await Promise.all([make().advance(true), make().advance(true)])
    expect(steps.prepare).toHaveBeenCalledTimes(1)
    expect(steps.broadcast).toHaveBeenCalledTimes(1)
  })

  it("prevents RPC submission when persisting the prepared hash fails", async () => {
    const { make, steps, storage } = fixture()
    const sent = vi.fn()
    steps.broadcast = async (_plan, onTxHash) => {
      await onTxHash("tx-hash", { recordNonce: 0n, relay: RELAY })
      sent()
    }
    const save = storage.setItem.getMockImplementation()!
    storage.setItem.mockImplementation(async (key, next) => {
      if (JSON.parse(next).bootstrapTx) throw new Error("disk full")
      await save(key, next)
    })
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
    await expect(make().advance(true)).rejects.toThrow("disk full")
    expect(sent).not.toHaveBeenCalled()
  })
})

describe("the approval gate", () => {
  it("holds the running advance's signal, and none after it", async () => {
    const gate = new ApprovalGate()
    const seen: (AbortSignal | boolean | undefined)[] = []
    const steps: MetadataMigrationSteps = {
      binding: async () => "bound",
      prepare: async () => {
        seen.push(gate.signal, gate.prompts)
        return "plan"
      },
      ready: async () => {},
      observe: async () => UNSETTLED,
      observeSubmitted: async () => ({ kind: "waiting" }),
      repairSubmitted: async () => {},
      broadcast: async () => {},
      rebroadcast: async () => {},
      recoverRemaining: async () => {},
    }
    const items = new Map<string, string>()
    const storage = {
      getItem: async (key: string) => items.get(key) ?? null,
      setItem: async (key: string, value: string) => void items.set(key, value),
    }
    const controller = new MetadataMigrationController(storage, steps, "key", undefined, gate)
    const run = new AbortController()

    await controller.advance(true, run.signal)

    expect(seen).toEqual([run.signal, true])
    expect(gate.signal).toBeUndefined()
    expect(gate.prompts).toBe(true)
  })
})
