import { describe, expect, it } from "vitest"
import {
  createClock,
  MetadataMigrationController,
  runMetadataMigration,
  type MetadataMigrationObservation,
  type MetadataMigrationSteps,
  type MigrationTxState,
} from "@obsidion/front-core/headless"
import { runMigrationQueue, upgradeApprovals } from "../../../src/flows/migration/runMigrationQueue"

describe("an upgrade's approvals", () => {
  it("has no count for an upgrade that asks nothing", () => {
    expect(upgradeApprovals([{ summary: { fees: "0", approvals: 0 } }, {}])).toBeUndefined()
  })
})

const UNSETTLED: MetadataMigrationObservation = {
  metadataSettled: false,
  updateExpired: false,
  fundsOnly: false,
  sent: false,
  complete: false,
}
const RELAY = {
  requestId: `0x${"01".repeat(32)}`,
  deadline: 1_800_000_000,
  attempt: 0,
  recordUpdate: "signed-update",
} as const

/** A durable controller on memory, over steps that fail the test unless the case gives them. */
function controllerOf(key: string, given: Partial<MetadataMigrationSteps>) {
  const memory = new Map<string, string>()
  const never = (name: string) => async () => {
    throw new Error(`unexpected ${name}`)
  }
  const steps: MetadataMigrationSteps = {
    binding: async () => "bound",
    prepare: async () => `${key}-plan`,
    ready: async () => {},
    observe: never("observe"),
    observeSubmitted: never("observeSubmitted"),
    repairSubmitted: never("repairSubmitted"),
    broadcast: never("broadcast"),
    rebroadcast: never("rebroadcast"),
    recoverRemaining: never("recoverRemaining"),
    ...given,
  }
  return new MetadataMigrationController(
    {
      getItem: async (k) => memory.get(k) ?? null,
      setItem: async (k, v) => void memory.set(k, v),
    },
    steps,
    key,
  )
}

describe("an upgrade's send pass", () => {
  it("sends the refunds once the account update's transaction is mined, before Ethereum runs it", async () => {
    /** What was sent, in order, with the account update's transaction as the chain then had it. */
    const sent: [string, MigrationTxState | undefined][] = []
    let updateTx: MigrationTxState | undefined
    let refundsSent = false
    const registration = controllerOf("registration", {
      // Ethereum never runs the update in this case: the record update never holds.
      observe: async () => ({ ...UNSETTLED, bootstrapStatus: updateTx }),
      broadcast: async (_plan, onTxHash) => {
        await onTxHash("0xupdate", { recordNonce: 0n, relay: RELAY })
        sent.push(["update", updateTx])
        updateTx = "pending"
      },
    })
    const funds = controllerOf("funds", {
      observe: async () => ({ ...UNSETTLED, fundsOnly: true, sent: refundsSent }),
      recoverRemaining: async (_plan, _signal, gate) => {
        if (refundsSent) return
        await gate!(async () => void sent.push(["refund", updateTx]))
        refundsSent = true
      },
    })
    // The chain between two passes: the update's transaction stays pending, is mined, and no more.
    const chain = [() => {}, () => (updateTx = "included"), () => {}]
    const wait = async () => {
      const next = chain.shift()
      if (!next) throw new Error("the queue waited for more than the mined transaction")
      next()
    }
    const handedOn: string[] = []

    const done = await runMigrationQueue(
      [
        { controller: registration, name: "registration" },
        { controller: funds, name: "funds" },
      ],
      {
        signal: new AbortController().signal,
        runMetadata: runMetadataMigration,
        page: { pace: { wait }, now: Date.now, seconds: createClock(1, Date.now) },
        onActive: () => () => {},
        onPrepared: () => {},
        onArriving: (job) => void handedOn.push(job.name),
      },
    )

    expect(done).toBe(true)
    expect(sent).toEqual([
      ["update", undefined],
      ["refund", "included"],
    ])
    expect(handedOn).toEqual(["registration", "funds"])
    expect(registration.getSnapshot()).toMatchObject({
      phase: "awaitingMessages",
      bootstrapTx: "0xupdate",
      updateRelay: RELAY,
    })
    expect(funds.getSnapshot()).toMatchObject({ phase: "arriving", fundsSent: true })
  })
})
