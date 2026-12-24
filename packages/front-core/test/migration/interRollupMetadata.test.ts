// @vitest-environment node
// The durable driver over the sdk's real service, frozen source and relay client. The wallet, the
// node and L1 are the sdk's test fakes, which record each transaction a run sends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { userRecordStateHash } from "@obsidion/l1-contracts/account_metadata_registry.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import type { FrozenRefundCandidate } from "../../../sdk/src/services/migration/FrozenMetadataMigrationSource.js"
import {
  accountUpdateFixture,
  MIGRATION_RAIL,
} from "../../../sdk/test/services/migration/accountUpdateFixture.js"
import {
  DAI,
  frozenSourceFixture,
  refundCall,
} from "../../../sdk/test/services/migration/frozenSourceFixture.js"
import {
  CHECKPOINTED,
  DROPPED,
  migrationRailFixture,
  NOW_MS,
  txHash,
  USER,
} from "../../../sdk/test/services/migration/migrationRailFixture.js"
import { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"
import type {
  MetadataMigrationRecord,
  MetadataMigrationSteps,
} from "../../src/core/migration/metadataMigrationFlow"
import type { StorageLock } from "../../src/core/storages/adapter"

const KEY = "upgrade"
type AccountFixture = Awaited<ReturnType<typeof accountUpdateFixture>>

const candidate = (id: string, amount: bigint): FrozenRefundCandidate => ({
  id,
  amount: String(amount),
  kind: "frozen-deposit",
})

/** The device's storage and its lock, which every tab's controllers share. */
function device() {
  const items = new Map<string, string>()
  const storage = {
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => void items.set(key, value),
  }
  let tail: Promise<unknown> = Promise.resolve()
  const lock: StorageLock = (fn) => {
    const next = tail.then(fn)
    tail = Promise.allSettled([next])
    return next
  }
  return {
    storage,
    /** A controller as a newly opened tab builds it: it holds no plan. */
    open: (key: string, steps: MetadataMigrationSteps) =>
      new MetadataMigrationController(storage, steps, key, lock),
    raw: (key: string) => items.get(key)!,
    saved: (key: string) => JSON.parse(items.get(key)!) as MetadataMigrationRecord,
  }
}

/** A relayer runs the account update the run saved, and the registry holds its record. */
async function runUpdate(f: AccountFixture, record: MetadataMigrationRecord) {
  await f.ran(record.updateRelay!.recordUpdate, true)
  f.l1.hash = userRecordStateHash(f.record)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("the run that updates the account", () => {
  it.each<[string, (f: AccountFixture, d: ReturnType<typeof device>) => Promise<void>]>([
    [
      "the destination's controller replaced",
      async (f) => void (f.destination.controller = `0x${"81".repeat(20)}`),
    ],
    [
      "another binding saved",
      (_f, d) =>
        d.storage.setItem(
          KEY,
          JSON.stringify({ ...d.saved(KEY), binding: `0x${"99".repeat(32)}` }),
        ),
    ],
    [
      "a plan an older build saved in the record",
      (_f, d) => d.storage.setItem(KEY, JSON.stringify({ ...d.saved(KEY), plan: "obsolete" })),
    ],
  ])("settles its sent update after a reopen with %s", async (_, change) => {
    const f = await accountUpdateFixture()
    const d = device()
    await d.open(KEY, f.service).advance(true)
    const sent = d.saved(KEY)
    expect(sent.bootstrapTx).toBe(txHash(1))
    f.chain.receipts.set(txHash(1), CHECKPOINTED)
    await change(f, d)
    await runUpdate(f, sent)

    expect(
      await d.open(KEY, f.make()).advance(false, undefined, { observeOnly: true }),
    ).toMatchObject({ phase: "done", bootstrapTx: txHash(1) })
    expect(f.chain.sent).toHaveLength(1)
    expect(f.sign).toHaveBeenCalledTimes(1)
  })

  it("signs and sends a finished upgrade's update again when the account's record must change", async () => {
    const f = await accountUpdateFixture()
    const d = device()
    await d.open(KEY, f.service).advance(true)
    f.chain.receipts.set(txHash(1), CHECKPOINTED)
    await runUpdate(f, d.saved(KEY))
    await expect(
      d.open(KEY, f.make()).advance(false, undefined, { observeOnly: true }),
    ).resolves.toMatchObject({ phase: "done" })

    f.record.resolverOperator = `0x${"c8".repeat(20)}`

    await expect(d.open(KEY, f.make()).advance(true)).resolves.toMatchObject({
      phase: "broadcasting",
      bootstrapTx: txHash(2),
      previousSetupTxs: [txHash(1)],
    })
    expect(f.chain.sent).toHaveLength(2)
    expect(f.sign).toHaveBeenCalledTimes(2)
  })

  it("asks once again for a dropped update, across two reopened controllers", async () => {
    const f = await accountUpdateFixture()
    const d = device()
    await d.open(KEY, f.service).advance(true)
    // The network dropped the transaction, and the allowance note it would have left.
    f.chain.receipts.set(txHash(1), DROPPED)
    f.chain.held.delete(MIGRATION_RAIL)

    const reopen = () => d.open(KEY, f.make()).advance(true)
    await Promise.all([reopen(), reopen()])

    expect(f.chain.sent.map((tx) => tx.hash)).toEqual([txHash(1), txHash(2)])
    expect(d.saved(KEY)).toMatchObject({ bootstrapTx: txHash(2), updateRelay: { attempt: 0 } })
    expect(f.sign).toHaveBeenCalledTimes(1)
  })

  it("is done once a relayer ran the first of two requests for its update", async () => {
    const f = await accountUpdateFixture()
    const d = device()
    const live = d.open(KEY, f.service)
    await live.advance(true)
    const first = d.saved(KEY)
    f.chain.receipts.set(txHash(1), DROPPED)
    f.chain.held.delete(MIGRATION_RAIL)
    expect(await live.advance()).toMatchObject({ bootstrapTx: txHash(2) })

    // The dropped transaction landed after all, and a relayer ran its request.
    await runUpdate(f, first)

    expect(await live.advance()).toMatchObject({ phase: "done" })
    expect(f.chain.sent).toHaveLength(2)
    expect(f.sign).toHaveBeenCalledTimes(1)
  })

  it("stops with the rail's refusal when the account's key opened the rail on another device", async () => {
    const f = await accountUpdateFixture()
    const d = device()
    f.chain.keySubscribed = true

    expect(await d.open(KEY, f.service).advance(true)).toMatchObject({
      phase: "needsAttention",
      error: { code: "migration.allowanceSpent" },
    })
    expect(f.chain.sent).toEqual([])
  })
})

describe("the run that moves a frozen source's funds", () => {
  it("sends each refund in a transaction of its own, before a relayer ran the account update", async () => {
    const rail = await migrationRailFixture({ railId: MIGRATION_RAIL })
    const frozen = await frozenSourceFixture(
      [candidate("a", 30n * DAI), candidate("b", 20n * DAI)],
      1,
      rail,
    )
    const f = await accountUpdateFixture({ rail })
    const d = device()
    const registration = d.open("registration", f.service)
    const funds = d.open("funds", f.make({ source: frozen.source, recoveryOnly: true }))

    await registration.advance(true)
    rail.chain.receipts.set(txHash(1), CHECKPOINTED)
    await funds.advance(true)

    const update = await rail.charge({
      call: await f.handleOps(d.saved("registration").updateRelay!.recordUpdate),
      gasLimit: RELAY_GAS_LIMITS.RECORD_UPDATE_FIRST_WRITE,
    })
    const refund = await rail.charge({
      call: refundCall(["a"]),
      gasLimit: RELAY_GAS_LIMITS.MIGRATION_FROZEN_DEPOSIT,
    })
    // Each transaction is charged one request: the account update's, or one refund's.
    const on = { railId: MIGRATION_RAIL, user: USER }
    expect(rail.chain.sent).toEqual([
      { hash: txHash(1), entrypoint: "subscribe", ...on, charge: update },
      { hash: txHash(2), entrypoint: "sponsor", ...on, charge: refund },
      { hash: txHash(3), entrypoint: "sponsor", ...on, charge: refund },
    ])
    expect(frozen.saved.get("remaining-0")!.call).toEqual(refundCall(["a"]))
    expect(frozen.saved.get("remaining-1")!.call).toEqual(refundCall(["b"]))
    // No relayer ran the account update yet: its run still waits for the record on L1.
    expect(await registration.advance()).toMatchObject({ phase: "awaitingMessages" })
    expect(d.saved("funds")).toMatchObject({ phase: "recovering", fundsSent: true })
    expect(d.saved("funds").bootstrapTx).toBeUndefined()
    expect(f.sign).toHaveBeenCalledTimes(1)
  })

  it.each([0, 1])(
    "resumes a tab that closed before it saved the next refund's hash, with %i already sent",
    async (sent) => {
      const frozen = await frozenSourceFixture([
        candidate("a", 30n * DAI),
        candidate("b", 20n * DAI),
      ])
      const f = await accountUpdateFixture({ rail: frozen })
      const d = device()
      const open = () => d.open(KEY, f.make({ source: frozen.make(), recoveryOnly: true }))
      const hashes = () =>
        [...frozen.saved.values()].flatMap((b) => (b.broadcastTx ? [b.broadcastTx] : []))
      /** Each sent refund lands: a relayer runs it, and the deposit rail claims its deposit. */
      const land = () => {
        for (const batch of frozen.saved.values()) {
          if (!batch.broadcastTx) continue
          frozen.chain.receipts.set(batch.broadcastTx, CHECKPOINTED)
          for (const id of batch.sourceSelection!) frozen.held.refunded.add(id)
          frozen.held.claimedUnder.set(batch.direct!.recipientCommitment, BigInt(batch.amount))
        }
      }
      // The tab closes inside the send that follows `sent` of them.
      const send = frozen.wallet.sendTx
      let sends = 0
      let checkpoint = ""
      frozen.wallet.sendTx = async (...args) => {
        if (sends++ !== sent) return send(...args)
        checkpoint = d.raw(KEY)
        throw new Error("tab closed before publication")
      }

      await open().advance(true)
      expect(JSON.parse(checkpoint)).toMatchObject({ fundsSent: true })
      const original = hashes()
      expect(original).toHaveLength(sent)
      land()
      await d.storage.setItem(KEY, checkpoint)

      const reopened = open()
      await reopened.advance(false, undefined, { observeOnly: true })
      expect(frozen.chain.sent).toHaveLength(sent)
      await reopened.advance(true)
      expect(hashes()).toEqual([txHash(1), txHash(2)])
      expect(hashes().slice(0, sent)).toEqual(original)
      land()
      await expect(open().advance(false, undefined, { observeOnly: true })).resolves.toMatchObject({
        phase: "done",
      })
      expect(frozen.chain.sent).toHaveLength(2)
    },
  )
})
