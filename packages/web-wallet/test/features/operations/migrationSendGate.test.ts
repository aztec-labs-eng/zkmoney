/**
 * An upgrade shares the single-flight prover with the user's own transactions through the REAL
 * proving gate and operations. Only the prepare pass is a user flow. The account update, each funds
 * send, and each re-send of the observe pass, is its own background operation. So the wait for the
 * account update's transaction to be mined holds no user flow.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  MetadataMigrationController,
  runMetadataMigration,
  type MetadataMigrationObservation,
  type MetadataMigrationRecord,
  type MetadataMigrationSteps,
  type MigrationTxState,
  userFlowActive,
} from "@obsidion/front-core"
import {
  backgroundSend,
  runGatedMigrationQueue,
} from "@obsidion/wallet-features/flows/migration/gatedMigration"
import { createPace } from "@obsidion/core/cadence"
import { createClock } from "@obsidion/front-core/headless"
import { operationRecord, testOperations, testSession } from "../../support/operations"

const POLL_MS = 5
const page = () => ({ pace: createPace(), now: Date.now, seconds: createClock(1, Date.now) })
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Resolves once `check` holds; fails the test if it never does. */
async function until(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => (resolve = res))
  return { promise, resolve }
}

const RELAY = {
  requestId: `0x${"01".repeat(32)}`,
  deadline: 1_800_000_000,
  attempt: 0,
  recordUpdate: "signed-update",
} as const

/** A durable controller on memory under `key`, or with `record` saved under its id. */
function controllerOf(steps: MetadataMigrationSteps, record: MetadataMigrationRecord | string) {
  const memory = new Map<string, string>()
  if (typeof record !== "string") memory.set(record.id, JSON.stringify(record))
  const key = typeof record === "string" ? record : record.id
  const controller = new MetadataMigrationController(
    {
      getItem: async (k: string) => memory.get(k) ?? null,
      setItem: async (k: string, v: string) => void memory.set(k, v),
    },
    steps,
    key,
  )
  return controller
}

/** Steps where every action fails the test unless the case replaces it. */
function steps(
  observe: () => MetadataMigrationObservation,
  patch: Partial<MetadataMigrationSteps>,
): MetadataMigrationSteps {
  const never = (name: string) => async () => {
    throw new Error(`unexpected ${name}`)
  }
  return {
    binding: async () => "bound",
    prepare: never("prepare"),
    ready: async () => {},
    observe: async () => observe(),
    observeSubmitted: never("observe submitted"),
    repairSubmitted: never("repair submitted"),
    broadcast: never("broadcast"),
    rebroadcast: never("rebroadcast"),
    recoverRemaining: never("recoverRemaining"),
    ...patch,
  }
}

const observation = (patch: Partial<MetadataMigrationObservation>) => ({
  metadataSettled: false,
  updateExpired: false,
  fundsOnly: false,
  sent: false,
  complete: false,
  ...patch,
})

beforeEach(() => {
  localStorage.clear()
  testOperations()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("an upgrade on the real proving gate", () => {
  it("prepares in one user flow, then sends the account update and the funds as background operations", async () => {
    const events: string[] = []
    let updateTx: MigrationTxState | undefined
    let fundsSent = false
    const inUserFlow = () => userFlowActive(testSession().page.prover.state.get())
    /** A step that sends one transaction: no user flow runs, and it has its own operation. */
    const background = (operationId?: string) => {
      expect(inUserFlow()).toBe(false)
      expect(operationRecord(operationId!)?.background).toBe(true)
    }

    // The registration run: Ethereum never runs its account update in this case.
    const registration = controllerOf(
      steps(() => observation({ bootstrapStatus: updateTx }), {
        prepare: async () => {
          expect(inUserFlow()).toBe(true)
          events.push("update-signed")
          return "registration-plan"
        },
        broadcast: async (_plan, onTxHash, operationId) => {
          background(operationId)
          await onTxHash("0xupdate", { recordNonce: 0n, relay: RELAY })
          events.push("update-asked")
          updateTx = "pending"
        },
      }),
      "registration",
    )
    const funds = controllerOf(
      steps(() => observation({ fundsOnly: true, sent: fundsSent }), {
        prepare: async () => {
          expect(inUserFlow()).toBe(true)
          events.push("funds-proven")
          return "funds-plan"
        },
        recoverRemaining: async (_plan, _signal, gate) => {
          // Every batch is sent: a later pass has nothing to send.
          if (fundsSent) return
          await gate!(async (operationId) => {
            background(operationId)
            events.push("funds-sent")
            fundsSent = true
          })
        },
      }),
      "funds",
    )

    const signal = new AbortController()
    const operationId = "migration_queue"
    const queue = runGatedMigrationQueue(
      testSession(),
      { operationId, flow: "migration", summary: "Upgrade" },
      [
        { controller: registration, name: "registration" },
        { controller: funds, name: "funds" },
      ],
      {
        signal: signal.signal,
        page: page(),
        runMetadata: runMetadataMigration,
        pollMs: POLL_MS,
        onActive: () => () => {},
        onPrepared: () => events.push("prepared"),
        onArriving: (job) => events.push(`${job.name}-handed-on`),
      },
    )
    // The send pass waits for the update's transaction; it holds no user flow while it waits.
    await until(() => updateTx === "pending", "the account update is asked for")
    expect(inUserFlow()).toBe(false)
    expect(operationRecord(operationId)).toMatchObject({ state: "local" })
    expect(operationRecord(operationId)?.background).toBeFalsy()
    expect(fundsSent).toBe(false)

    updateTx = "included"
    await expect(queue).resolves.toBe(true)
    expect(events).toEqual([
      "update-signed",
      "funds-proven",
      "prepared",
      "update-asked",
      "registration-handed-on",
      "funds-sent",
      "funds-handed-on",
    ])
    // The bell row covered the whole upgrade, and ended with it.
    expect(operationRecord(operationId)?.state).toBe("settled")
  })

  it("holds an observe pass's re-send while a user flow runs, and sends it once the flow ends", async () => {
    const sent = vi.fn()
    const observed = controllerOf(
      steps(() => observation({ metadataSettled: true, sent: true }), {
        observeSubmitted: async () => ({ kind: "repair" }),
        repairSubmitted: async (_signal, gate) => {
          await gate!(async (operationId) => {
            expect(userFlowActive(testSession().page.prover.state.get())).toBe(false)
            sent(operationId)
          })
        },
      }),
      {
        id: "observed",
        binding: "bound",
        phase: "arriving",
        plan: "plan",
        bootstrapTx: "0xbootstrap",
      },
    )
    const userTx = deferred()
    const flow = testSession().page.prover.runUserFlow(() => userTx.promise)

    const signal = new AbortController()
    const follow = runMetadataMigration(observed, {
      signal: signal.signal,
      page: page(),
      observeOnly: true,
      pollMs: POLL_MS,
      exclusive: backgroundSend(testSession()),
    })
    for (let i = 0; i < 5; i++) await flush()
    expect(sent).not.toHaveBeenCalled()

    userTx.resolve()
    await flow
    await until(() => sent.mock.calls.length > 0, "the re-send runs")
    expect(operationRecord(sent.mock.calls[0]![0])?.background).toBe(true)
    signal.abort()
    await follow
  })
})
