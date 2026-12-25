/**
 * A withdrawal's messages on disk. The rows of older builds are written out by hand: they hold one
 * message's facts on the record itself, and such a build rewrites only those after a rollback.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { WithdrawalFinalizationReader } from "@obsidion/sdk"
import { canSelfFinalizeWithdrawal } from "../../src/core/services/bridge/withdrawalPhases"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../src/engine/store/memoryBackend"
import { memoryStore } from "../../src/engine/store/store"
import { withdrawalMessageFacts } from "../../src/engine/withdrawals/withdrawalMessage"
import { createWithdrawals, storedWithdrawals } from "../../src/engine/withdrawals/withdrawals"
import {
  revivePendingWithdrawal,
  withdrawalStepper,
  type TrackerWiring,
  type WithdrawalTrackerNode,
} from "../../src/engine/withdrawals/withdrawalTracker"
import { convertRetiredMoves } from "../../src/storageMigrations/savingsMoves"
import { KEY_WITHDRAWALS } from "../../src/storageMigrations/withdrawals"

const hash = (byte: string) => `0x${byte.repeat(32)}` as const
const [BURN, ID, RELEASE, SENT, ATTESTED] = ["1b", "1d", "4e", "5e", "07"].map(hash)
const ALICE = "0x0000000000000000000000000000000000000001"
const BOB = "0x0000000000000000000000000000000000000002"
const ROW = "acct/withdrawals/w1"

/** A burn waiting on its release, as a build without `messages` stored it. */
const WAITING = {
  localId: "w1",
  version: 2,
  networkId: "0xnet",
  phase: "finalizing_l1",
  phaseEnteredAt: 1_000,
  recipient: ALICE,
  recipientProvenance: "saved-recipient",
  amount: "9",
  rawAmount: "9000000",
  tokenSymbol: "DAI",
  tokenDecimals: 6,
  startTime: 1_000,
  l2TxHash: BURN,
  withdrawalId: ID,
  finalizationRequest: "0xfeed",
}
const RELEASED = { phase: "done", endTime: 2_000, l1TxHash: RELEASE, receivedAmount: "8800000" }
const UNRELEASED = { withdrawalId: ID, finalizationRequest: "0xfeed", amount: "9000000" }

const row = (record: object) => memoryBackend(new Map([[ROW, JSON.stringify(record)]]))
const blob = (...copies: object[]) =>
  memoryBackend(new Map([[KEY_WITHDRAWALS, JSON.stringify({ ...copies })]]))
const store = (backend: MemoryBackend) =>
  createWithdrawals({ db: openDatabase(backend), now: () => 3_000 })
const read = async (backend: MemoryBackend) => (await store(backend).get("w1"))!
const retired = ({ entries }: MemoryBackend) =>
  storedWithdrawals({
    get: (key) => entries.get(key),
    keys: (prefix) => [...entries.keys()].filter((key) => key.startsWith(prefix)),
  })[0]
const imported = async (backend: MemoryBackend) => {
  const here = memoryBackend()
  await store(here).adopt({ ...retired(backend), networkId: "0xnet" })
  return read(here)
}
/** The record as a build without `messages` reads it. */
const older = (backend: MemoryBackend) => {
  const { messages: _, ...record } = JSON.parse(backend.entries.get(ROW)!)
  return record
}
/** That build's write: `fields` over the stored record, whose list it keeps unread. */
const olderWrites = (backend: MemoryBackend, fields: object) =>
  backend.entries.set(ROW, JSON.stringify({ ...JSON.parse(backend.entries.get(ROW)!), ...fields }))
/** `WAITING` as this build stores it, its message holding `facts` too. */
const saved = async (...messages: object[]) => {
  const backend = memoryBackend()
  const list = messages.map((facts) => ({ ...UNRELEASED, released: false, ...facts }))
  await store(backend).create({ ...WAITING, messages: list } as never)
  return backend
}

describe("a withdrawal an older build stored", () => {
  it.each([
    ["the store", row, read],
    ["the blob's import", blob, read],
    ["a retired database's rows", row, retired],
    ["a retired database's blob", blob, retired],
    ["the historic import", row, imported],
  ])("reads as one of one message through %s", async (_, stored, reader) => {
    expect((await reader(stored(WAITING))).messages).toEqual([{ ...UNRELEASED, released: false }])
    expect((await reader(stored({ ...WAITING, ...RELEASED }))).messages).toEqual([
      {
        ...UNRELEASED,
        released: true,
        outcome: { kind: "unknown", l1TxHash: RELEASE, payout: "8800000" },
      },
    ])
  })

  it("gives its release to the Savings move it paid for", async () => {
    const burn = { ...WAITING, ...RELEASED, skyMove: { relayerTip: "1", factory: BOB } }
    const move = { withdrawalLocalId: "w1", direction: "in", amount: "9", startTime: 1 }
    const keys = { escrow: ALICE, nonce: ID, recipientCommitment: ID, retired: true }
    const backend = row(burn)
    backend.entries.set("acct/savingsMoves/w1", JSON.stringify({ ...move, ...keys }))

    const sky = async () => ({ id: "sky", factory: BOB } as const)
    const converted = await convertRetiredMoves(openDatabase(backend), sky)
    expect(converted?.records).toMatchObject([{ withdrawalId: ID, l1: { releaseTx: RELEASE } }])
  })

  it("keeps the release either copy in the blob saw", async () => {
    const seen = { ...WAITING, localId: "W1", phase: "swapping", l1TxHash: RELEASE }
    const { phase, messages } = await read(blob(seen, { ...WAITING, phase: "failed" }))
    expect(phase).toBe("failed")
    expect(messages).toMatchObject([{ released: true, outcome: { l1TxHash: RELEASE } }])
  })
})

describe("a withdrawal of one message, after a rollback", () => {
  it("is to the older build what that build would have stored", async () => {
    const backend = row(WAITING)
    const { l1TxHash, receivedAmount: payout, ...fields } = RELEASED
    const seen = { withdrawalId: ID, l2TxHash: BURN, reorgEpoch: undefined }
    const spent = [{ withdrawalId: ID, outcome: { kind: "unknown", l1TxHash, payout } }] as const
    const done = { ...fields, phase: "done" } as const
    const here = store(backend)
    await here.apply("w1", { type: "messageReleased", ...seen })
    await here.apply("w1", { type: "settled", spent, fields: done, ...seen })
    expect(older(backend)).toEqual({ ...WAITING, ...RELEASED })
  })

  const { withdrawalId, ...sent } = { ...WAITING, phase: "submitting" }
  const finalizationRequest = "0xfeed" as const
  /** `sent` as this build stores it, its message named by the send. */
  const boundBurn = async () => {
    const backend = row(sent)
    const identities = [{ withdrawalId, messageHash: ATTESTED, finalizationRequest }]
    const seen = { l2TxHash: BURN, reorgEpoch: undefined }
    await store(backend).apply("w1", { type: "bound", identities, ...seen })
    return backend
  }

  it("is a burn the older build can still see mined, and keeps the ID its send gave it", async () => {
    const backend = await boundBurn()
    // The older build marks a sent burn mined only as it reads the burn's ID.
    expect(older(backend)).toEqual(sent)
    const bound = [{ withdrawalId, messageHash: ATTESTED, released: false }]
    expect((await read(backend)).messages).toMatchObject(bound)

    olderWrites(backend, { phase: "l2_mined", withdrawalId })
    expect(await read(backend)).toMatchObject({ phase: "l2_mined", messages: bound })
  })

  // The older build saves what became of a sent burn first, and the ID of a mined one after.
  it.each([
    ["saw mined and had not named", { phase: "l2_mined" }],
    ["gave up", { phase: "failed", failure: { code: "withdrawal.dropped" }, endTime: 2_000 }],
  ])("is named again from the chain where the older build %s it", async (_, outcome) => {
    const backend = await boundBurn()
    olderWrites(backend, outcome)
    const db = openDatabase(backend)
    const here = createWithdrawals({ db, now: () => 3_000 })
    await here.all()
    // A node that refuses a later burn for this one says it still holds it.
    await revivePendingWithdrawal(here, BURN)
    const receipt = { status: TxStatus.CHECKPOINTED, blockNumber: 7 }
    const wiring: TrackerWiring = {
      db,
      node: { getTxReceipt: async () => receipt } as unknown as WithdrawalTrackerNode,
      live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
      deployment: { portal: ALICE, l2Token: ID },
      finalizationReader: {} as WithdrawalFinalizationReader,
      withdrawalIds: async () => [
        { withdrawalId: Buffer32.fromString(withdrawalId), messageHash: Fr.fromString(ATTESTED) },
      ],
    }
    await withdrawalStepper(here, wiring, () => 3_000)()
    const messages = [{ ...UNRELEASED, messageHash: ATTESTED, released: false }]
    expect(await read(backend)).toMatchObject({ phase: "awaiting_proven", messages })
  })

  it("names a recovery's tx and beneficiary to the older build", async () => {
    const outcome = { kind: "recovered", beneficiary: BOB, payout: "9", l1TxHash: RELEASE }
    const backend = await saved({ released: true, outcome })
    const recovery = { recoveryTxHash: RELEASE, recoveryTarget: BOB }
    expect(older(backend)).toMatchObject({ ...recovery, l1TxHash: RELEASE, receivedAmount: "9" })
    expect((await read(backend)).messages).toMatchObject([{ released: true, outcome }])
  })

  it("is recovered to the older build too, where that was read after it ended", async () => {
    const backend = await saved({ released: true, outcome: { kind: "unknown" } })
    olderWrites(backend, { phase: "done", endTime: 2_000 })
    await store(backend).apply("w1", {
      type: "messageOutcome",
      withdrawalId: ID,
      l2TxHash: BURN,
      reorgEpoch: undefined,
      outcome: { kind: "recovered", beneficiary: BOB, payout: "9", l1TxHash: RELEASE },
    })
    const recovery = { recoveryTxHash: RELEASE, recoveryTarget: BOB }
    expect(older(backend)).toMatchObject({ phase: "recovered", endTime: 2_000, ...recovery })
  })

  it("takes the release the older build saw, and keeps what that build cannot say", async () => {
    const backend = await saved({ messageHash: ATTESTED })
    olderWrites(backend, RELEASED)
    expect((await read(backend)).messages).toMatchObject([
      { messageHash: ATTESTED, released: true, outcome: { l1TxHash: RELEASE, payout: "8800000" } },
    ])
  })

  it.each(["succeeded", "pending", "failed"])(
    "takes the older build's demotion and the message it bound instead of one with a %s release",
    async (state) => {
      const manualRelease = { hash: SENT, state }
      const backend = await saved({ messageHash: ATTESTED, manualRelease })
      const rebound = { phase: "awaiting_proven", withdrawalId: hash("2d"), reorgEpoch: 1 }
      olderWrites(backend, { ...rebound, finalizeTxHash: undefined })
      const { phase, messages } = await read(backend)
      const { withdrawalId } = rebound
      expect(phase).toBe(rebound.phase)
      expect(messages).toEqual([{ ...UNRELEASED, withdrawalId, released: false }])
    },
  )

  it("offers the retry in the older build while a manual release is pending", async () => {
    const manualRelease = { hash: SENT, state: "pending" }
    const backend = await saved({ manualRelease })
    expect(older(backend)).toEqual(WAITING)
    expect((await read(backend)).messages).toMatchObject([{ manualRelease }])
    expect(canSelfFinalizeWithdrawal(await read(backend), Number.MAX_SAFE_INTEGER)).toBe(true)

    // The pending one reverted, and the older build's retry succeeded.
    olderWrites(backend, { finalizeTxHash: RELEASE })
    expect(withdrawalMessageFacts(await read(backend)).finalizeTxHash).toBe(RELEASE)
  })
})

describe("a withdrawal of several messages, after a rollback", () => {
  const second = { withdrawalId: hash("2d") }
  const recovery = { phase: "recovered", recoveryTxHash: RELEASE, recoveryTarget: BOB }

  it.each([
    ["done", RELEASED],
    ["recovered", { ...RELEASED, ...recovery }],
  ])("waits on L1 again where the older build read it %s off its first", async (_, settled) => {
    const backend = await saved({}, second)
    olderWrites(backend, settled)
    const record = await read(backend)
    expect(record).toMatchObject({ phase: "finalizing_l1", l2TxHash: BURN })
    expect(record.messages.map((m) => m.released)).toEqual([false, false])
    for (const field of ["endTime", "recoveryTxHash", "recoveryTarget"])
      expect(record).not.toHaveProperty(field)
  })

  // The older build clears a sent release as it demotes, but only beside the list it cannot read.
  it.each<[string, object, boolean]>([
    ["took the burn back", { phase: "awaiting_proven", reorgEpoch: 1 }, false],
    ["took it back and proved it again", { withdrawalId: ID, reorgEpoch: 1 }, false],
    [
      "settled it off its first after that",
      { ...RELEASED, withdrawalId: ID, reorgEpoch: 1 },
      false,
    ],
    ["only followed it", { withdrawalId: ID }, true],
  ])(
    "keeps a release the user sent only while its burn stands: the build %s",
    async (_, wrote, kept) => {
      const manualRelease = { hash: SENT, state: "succeeded" }
      const backend = await saved({ released: true, manualRelease }, { ...second, manualRelease })
      olderWrites(backend, wrote)
      const { messages } = await read(backend)
      expect(messages.map((m) => m.manualRelease)).toEqual([
        manualRelease,
        kept ? manualRelease : undefined,
      ])
    },
  )

  it("keeps a release the user sent for a burn this build saw mined again", async () => {
    const manualRelease = { hash: SENT, state: "pending" }
    const backend = memoryBackend()
    const messages = [UNRELEASED, second].map((m) => ({ ...m, released: false, manualRelease }))
    await store(backend).create({ ...WAITING, reorgEpoch: 1, messages } as never)
    expect((await read(backend)).messages).toMatchObject([{ manualRelease }, { manualRelease }])
  })

  it("stays done where every message is released", async () => {
    const backend = await saved({ released: true }, { ...second, released: true })
    olderWrites(backend, RELEASED)
    expect(await read(backend)).toMatchObject({ phase: "done", endTime: RELEASED.endTime })
  })
})

it("fills in where a settled release is once, and keeps who it paid", async () => {
  const outcome = { kind: "paid", beneficiary: ALICE, payout: "9", l1TxHash: RELEASE }
  const releasedIn = { blockNumber: "200", logIndex: 4 }
  const backend = await saved({ released: true, outcome })
  for (const place of [releasedIn, { ...releasedIn, logIndex: 5 }])
    await store(backend).apply("w1", {
      type: "messageOutcome",
      withdrawalId: ID,
      l2TxHash: BURN,
      reorgEpoch: undefined,
      outcome: { kind: "unknown", releasedIn: place },
    })
  expect((await read(backend)).messages).toMatchObject([{ outcome: { ...outcome, releasedIn } }])
})

it("keeps each of several messages, and refuses to read them as one", async () => {
  const outcome = { kind: "paid", beneficiary: ALICE, payout: "4", l1TxHash: RELEASE }
  const several = [
    { amount: "5000000", withdrawalId: ID, messageHash: ATTESTED, released: true, outcome },
    { amount: "4000000", withdrawalId: hash("2d"), released: false },
  ]
  const backend = await saved(...several)
  const listed = { ...WAITING, withdrawalId: undefined, finalizationRequest: undefined }
  expect(older(backend)).toEqual(listed)
  await store(backend).apply("w1", { type: "unspent" })
  const record = await read(backend)
  expect(record.messages).toEqual(several.map((m) => ({ finalizationRequest: "0xfeed", ...m })))
  expect(() => withdrawalMessageFacts(record)).toThrow(
    expect.objectContaining({ code: "invariant" }),
  )
})
