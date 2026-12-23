// An account's record update: one relay request for its `handleOps`, whose fate L1 decides.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { userRecordStateHash } from "@obsidion/l1-contracts/account_metadata_registry.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import { MAX_MIGRATION_RESENDS } from "../../../src/services/migration/FrozenMetadataMigrationSource.js"
import {
  accountUpdateFixture as fixture,
  ENDED_AT,
  LIVE_UNTIL,
  MIGRATION_RAIL,
  REGISTERED_RAIL,
} from "./accountUpdateFixture.js"
import { DEADLINE, DROPPED, NOW_MS, PENDING, txHash, USER } from "./migrationRailFixture.js"

type Fixture = Awaited<ReturnType<typeof fixture>>
type Sent = Awaited<ReturnType<Fixture["sendUpdate"]>>

/** The request's last ask. */
const LAST = MAX_MIGRATION_RESENDS
/** The device's clock runs past the request's deadline while L1's has not. */
const AHEAD = () => void vi.setSystemTime(ENDED_AT)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("sending an account update", () => {
  it("asks for an upgrading account's on the migration rail, alone in its transaction", async () => {
    const f = await fixture()

    const { plan, updateRelay } = await f.sendUpdate()

    expect(f.chain.sent).toEqual([
      {
        hash: txHash(1),
        entrypoint: "subscribe",
        railId: MIGRATION_RAIL,
        user: USER,
        charge: await f.charge({
          call: await f.handleOps(updateRelay.recordUpdate),
          gasLimit: RELAY_GAS_LIMITS.RECORD_UPDATE_FIRST_WRITE,
        }),
      },
    ])
    expect(f.saved).toEqual([
      {
        hash: txHash(1),
        recordNonce: 3n,
        relay: {
          requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
          deadline: DEADLINE,
          attempt: 0,
          recordUpdate: JSON.parse(plan).recordUpdate,
        },
      },
    ])
  })

  it("asks for a registered account's on its everyday rail, at a record update's measured gas", async () => {
    const f = await fixture()
    f.chain.held.add(REGISTERED_RAIL)

    const { updateRelay } = await f.sendUpdate()

    expect(f.chain.sent).toEqual([
      {
        hash: txHash(1),
        entrypoint: "sponsor",
        railId: REGISTERED_RAIL,
        user: USER,
        charge: await f.charge(
          {
            call: await f.handleOps(updateRelay.recordUpdate),
            gasLimit: RELAY_GAS_LIMITS.RECORD_UPDATE_FIRST_WRITE,
          },
          f.registered,
        ),
      },
    ])
  })

  it("refuses to open the rail for a bootstrap key that opened it before", async () => {
    const f = await fixture()
    // Another device opened the rail, and this one holds no allowance note.
    f.chain.keySubscribed = true
    const plan = await f.service.prepare()

    await expect(f.service.broadcast(plan, f.save)).rejects.toMatchObject({
      code: "migration.allowanceSpent",
    })
    expect(f.chain.sent).toEqual([])
    expect(f.saved).toEqual([])
  })

  it.each<[string, (f: Fixture) => void, number]>([
    ["for more, once its request expired unrun", (f) => f.at(ENDED_AT), 1],
    ["for the same, while its request could still run", (f) => f.at(LIVE_UNTIL), 0],
    ["for the same, while only the device's clock is past it", AHEAD, 0],
  ])("asks again %s, with the signature it holds", async (_, pass, attempt) => {
    const f = await fixture()
    const { updateRelay } = await f.sendUpdate()
    pass(f)

    await f.service.rebroadcast(updateRelay, f.save)

    expect(f.chain.sent[1]).toEqual({
      hash: txHash(2),
      entrypoint: "sponsor",
      railId: MIGRATION_RAIL,
      user: USER,
      charge: await f.charge({
        call: await f.handleOps(updateRelay.recordUpdate),
        gasLimit: RELAY_GAS_LIMITS.RECORD_UPDATE_FIRST_WRITE,
        attempt,
      }),
    })
    expect(f.saved[1]!.relay).toMatchObject({ attempt, recordUpdate: updateRelay.recordUpdate })
    expect(f.saved[1]!.relay.requestId).not.toBe(updateRelay.requestId)
    expect(f.sign).toHaveBeenCalledTimes(1)
  })
})

describe("following a sent account update", () => {
  it.each<[string, (f: Fixture) => void, number, boolean]>([
    ["waits while a relayer may still run it", (f) => f.at(LIVE_UNTIL), 0, false],
    ["asks again once its request expired unrun", (f) => f.at(ENDED_AT), 0, true],
    ["waits while only the device's clock is past its request", AHEAD, 0, false],
    ["goes on while only the device's clock is past its last request", AHEAD, LAST, false],
  ])("%s", async (_, pass, attempt, updateExpired) => {
    const f = await fixture()
    const sent = await f.sendUpdate()
    pass(f)

    expect(
      await f.service.observe({ ...sent, updateRelay: { ...sent.updateRelay, attempt } }),
    ).toMatchObject({ bootstrapStatus: "included", metadataSettled: false, updateExpired })
  })

  it("stops the run once every request for it expired unrun", async () => {
    const f = await fixture()
    const sent = await f.sendUpdate()
    f.at(ENDED_AT)

    await expect(
      f.service.observe({ ...sent, updateRelay: { ...sent.updateRelay, attempt: LAST } }),
    ).rejects.toMatchObject({ halt: "reverted" })
  })

  it("is settled by the record on L1, whatever became of its request", async () => {
    const f = await fixture()
    const sent = await f.sendUpdate()
    f.l1.hash = userRecordStateHash(f.record)
    f.at(ENDED_AT)

    expect(await f.service.observe(sent)).toMatchObject({
      metadataSettled: true,
      updateExpired: false,
      complete: true,
    })
  })

  it("stops the run when a relayer ran it and the account's call failed inside", async () => {
    const f = await fixture()
    const sent = await f.sendUpdate()
    await f.ran(sent.updateRelay.recordUpdate, false)

    await expect(f.service.observe(sent)).rejects.toMatchObject({ halt: "reverted" })
  })
})

describe("an interrupted run's account update", () => {
  it.each<[string, (f: Fixture, sent: Sent) => void, string]>([
    [
      "waits while its transaction may still land",
      (f, sent) => void f.chain.receipts.set(sent.bootstrapTx, PENDING),
      "waiting",
    ],
    ["waits while a relayer may still run it", () => {}, "waiting"],
    [
      "is asked again from the saved one once its request expired unrun",
      (f) => f.at(ENDED_AT),
      "update",
    ],
    ["waits while only the device's clock is past its request", AHEAD, "waiting"],
    [
      "is asked again from the saved one when its transaction was dropped",
      (f, sent) => void f.chain.receipts.set(sent.bootstrapTx, DROPPED),
      "update",
    ],
    [
      "is signed anew once the record it was signed over changed",
      (f, sent) => {
        f.chain.receipts.set(sent.bootstrapTx, DROPPED)
        f.l1.hash = `0x${"99".repeat(32)}`
      },
      "replan",
    ],
    [
      "is signed anew once its nonce is used and the record is not the upgrade's",
      (f) => void (f.l1.nonce += 1n),
      "replan",
    ],
    [
      "waits when the update ran while its nonce was read",
      (f) =>
        Object.defineProperty(f.l1, "nonce", {
          get: () => {
            f.l1.hash = userRecordStateHash(f.record)
            return 4n
          },
        }),
      "waiting",
    ],
    [
      "follows the source's journal once the record is the upgrade's",
      (f) => void (f.l1.hash = userRecordStateHash(f.record)),
      "complete",
    ],
  ])("%s", async (_, happen, kind) => {
    const f = await fixture()
    const sent = await f.sendUpdate()
    happen(f, sent)

    expect(
      await f.service.observeSubmitted({
        bootstrapTx: sent.bootstrapTx,
        updateRelay: sent.updateRelay,
        recordNonce: "3",
      }),
    ).toEqual({ kind })
  })

  it("is signed anew when an older build broadcast it, which left no request to ask again", async () => {
    const f = await fixture()
    const { bootstrapTx } = await f.sendUpdate()

    expect(await f.service.observeSubmitted({ bootstrapTx, recordNonce: "3" })).toEqual({
      kind: "replan",
    })
  })

  it("stops the run when its transaction reverted in a final block", async () => {
    const f = await fixture()
    const { bootstrapTx, updateRelay } = await f.sendUpdate()
    f.chain.receipts.set(bootstrapTx, {
      status: TxStatus.FINALIZED,
      executionResult: TxExecutionResult.REVERTED,
    })

    await expect(
      f.service.observeSubmitted({ bootstrapTx, updateRelay, recordNonce: "3" }),
    ).rejects.toMatchObject({ halt: "reverted" })
  })

  it("does not call funds settled that a run sent and its source kept no journal of", async () => {
    const f = await fixture()
    f.l1.hash = userRecordStateHash(f.record)

    expect(await f.service.observeSubmitted({ fundsSent: true })).toEqual({ kind: "unknown" })
  })
})
