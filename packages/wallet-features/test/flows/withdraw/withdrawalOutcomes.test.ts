/** What the Task reads, after a withdrawal ended, of releases nobody could read as it did. */
import {
  burnSeen,
  keyedService,
  memoryStore,
  startRuntime,
  type Service,
  type TrackerRails,
  type WithdrawalBurnFields,
} from "@obsidion/front-core/headless"
import { createPace } from "@obsidion/core/cadence"
import type { Hex } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  BLOCK,
  burnOf,
  DAY_MS,
  gasShare,
  hash,
  ID_1,
  ID_2,
  LATER,
  LOOKBACK,
  outcomes,
  paidIn,
  placedIn,
  recoveredIn,
  recovery,
  release,
  SUBSIDY,
  TARGET,
  TX_1,
  TX_2,
  unwrapped,
  usual,
} from "../../../../front-core/test/engine/withdrawals/releasedBurn"
import { later } from "../../../../front-core/test/engine/taskTable"
import {
  DAI,
  paid,
  PORTAL,
  RECIPIENT,
  releaseOf,
  TIP,
  tipTo,
  transfer,
} from "../../../../sdk/test/utils/releaseReceipts.js"
import { sessionRails, withdrawalOutcomes } from "../../../src/flows/withdraw/withdrawalOutcomes"

type Burn = Awaited<ReturnType<typeof burnOf>>

/** A session of `burn`'s wallet, as it was opened, with the Task alone. */
function start(
  { rails, clock, l1 }: Burn,
  { db, store }: Pick<Burn, "db" | "store">,
  build = async (): Promise<TrackerRails | null> => rails,
  given?: Service<TrackerRails | null>,
) {
  const now = () => clock.now
  const page = keyedService("withdrawalRails", { retry: "manual" }, () => {
    l1.calls.push("rails")
    return build()
  })
  const service = given ?? sessionRails({ store, now }, page)
  const runtime = startRuntime([withdrawalOutcomes({ db, store, rails: service, now })], {
    db,
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now,
    sinceLoad: now,
  })
  return { stop: () => (runtime.stop(), service.close()) }
}

/** Lets a session run through every retry its bound allows. */
const letRun = () => vi.advanceTimersByTimeAsync(DAY_MS)

/** Runs one such session to its end. */
async function runSession(burn: Burn, opened: Pick<Burn, "db" | "store"> = burn) {
  const running = start(burn, opened)
  await letRun()
  running.stop()
}

describe("an outcome a withdrawal ended without", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** A withdrawal that ended while L1 showed it spent and no node held its releases' logs. */
  async function endedUnread(...[ids, txs, ...rest]: Partial<Parameters<typeof burnOf>>) {
    const burn = await burnOf(
      ids ?? [ID_1],
      txs ?? [release(TX_1, BLOCK, releaseOf(ID_1, usual))],
      ...rest,
    )
    vi.setSystemTime(burn.clock.now)
    vi.spyOn(burn.l1.reader, "releasesOf").mockResolvedValueOnce([])
    await burn.pass()
    const ended = await burn.record()
    expect(ended.phase).toBe("done")
    expect(outcomes(ended).map((outcome) => outcome?.kind)).toEqual(
      ended.messages.map(() => "unknown"),
    )
    return burn
  }
  /** Saves the release tx an older build kept of the first message. */
  async function keepTx({ store, record }: Burn, txHash: Hex) {
    const outcome = { kind: "unknown", l1TxHash: txHash, payout: "1" } as const
    const seen = burnSeen(await record())
    await store.apply("w1", { type: "messageOutcome", withdrawalId: ID_1, outcome, ...seen })
  }

  it("is read in the next session once L1 shows it, and changes nothing else", async () => {
    const burn = await endedUnread()
    const { l1, record, open } = burn
    vi.spyOn(l1.reader, "releasesOf").mockResolvedValueOnce([undefined])
    const ended = await record()
    const reopened = await open()
    await runSession(burn, reopened)
    expect(await reopened.record()).toEqual({
      ...ended,
      messages: [{ ...ended.messages[0], outcome: paidIn(TX_1) }],
    })
  })

  /** Five more such withdrawals, each newer than the last; the IDs of their messages. */
  async function fiveMore({ store, record }: Burn) {
    const ended = await record()
    const ids = ["31", "32", "33", "34", "35"].map(hash)
    for (const [i, withdrawalId] of ids.entries())
      await store.create({
        ...ended,
        networkId: ended.networkId!,
        localId: `other${i}`,
        l2TxHash: hash(`2${i}`),
        startTime: ended.startTime + i + 1,
        messages: [{ ...ended.messages[0], withdrawalId }],
      })
    return ids
  }

  it("is read of every withdrawal that ended without one", async () => {
    const burn = await endedUnread()
    for (const [i, id] of (await fiveMore(burn)).entries())
      burn.l1.txs.push(release(id, LATER + BigInt(i), releaseOf(id, usual)))
    await runSession(burn)
    const { records } = burn.store.list.get()
    expect(records.flatMap(outcomes).map((outcome) => outcome?.kind)).toEqual(
      records.map(() => "paid"),
    )
  })

  it("is read behind newer ones that keep failing", async () => {
    const burn = await endedUnread()
    for (const [i, id] of (await fiveMore(burn)).entries()) {
      burn.l1.txs.push(release(id, LATER + BigInt(i), releaseOf(id, usual)))
      burn.l1.down.add(id)
    }
    await runSession(burn)
    expect(outcomes(await burn.record())).toEqual([paidIn(TX_1)])
  })

  it("is read from one receipt with every other release of the burn in its tx", async () => {
    const burn = await endedUnread(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual), releaseOf(ID_2, usual))],
    )
    await keepTx(burn, TX_1)
    burn.l1.calls.length = 0
    await runSession(burn)
    expect(outcomes(await burn.record())).toEqual([paidIn(TX_1), paidIn(TX_1)])
    const receipts = burn.l1.calls.filter((read) => read === "eth_getTransactionReceipt")
    expect(receipts).toHaveLength(1)
  })

  it("is searched for no further back than the reader looks, however old the burn", async () => {
    const recent = BLOCK + 2n * LOOKBACK
    const burn = await endedUnread(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual)), release(TX_2, recent, releaseOf(ID_2, usual))],
      { maxLookbackBlocks: LOOKBACK },
    )
    await runSession(burn)
    expect(outcomes(await burn.record())).toEqual([{ kind: "unknown" }, paidIn(TX_2)])

    // A tx it knows needs no search.
    await keepTx(burn, TX_1)
    await runSession(burn)
    expect(outcomes(await burn.record())).toEqual([paidIn(TX_1), paidIn(TX_2)])
  })

  it("is kept beside one whose receipt cannot be read, which is read later", async () => {
    const burn = await endedUnread(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual)), release(TX_2, LATER, recovery(ID_2))],
    )
    burn.l1.down.add(TX_2)
    await runSession(burn)
    const reopened = await burn.open()
    expect(outcomes(await reopened.record())).toMatchObject([paidIn(TX_1), { kind: "unknown" }])

    burn.l1.down = new Set<string>([TX_1])
    await runSession(burn, reopened)
    expect(outcomes(await reopened.record())).toEqual([paidIn(TX_1), recoveredIn(TX_2)])
  })

  it("is not taken from a tx that a reorg ran again without the release", async () => {
    const burn = await endedUnread()
    await keepTx(burn, TX_1)
    burn.l1.txs.splice(0, 1, release(TX_1, BLOCK, [paid]), release(TX_2, LATER, recovery(ID_1)))
    await runSession(burn)
    expect(outcomes(await burn.record())).toEqual([recoveredIn(TX_2)])
  })

  it.each<[string, string, Partial<WithdrawalBurnFields>]>([
    ["the subsidy that also paid the recipient is known", "subsidy", {}],
    [
      "that subsidy is known, of a burn dated only by its rebuild",
      "subsidy",
      { rebuilt: true, startTimeEstimated: true },
    ],
    [
      "its receipt can be read, of a burn whose executor the wallet does not know",
      "eth_getTransactionReceipt",
      { deployment: { portal: PORTAL, l2Token: hash("0b") } },
    ],
  ])("is read once %s", async (_, down, fields) => {
    const run = fields.deployment
      ? usual
      : [paid, tipTo(RECIPIENT), transfer(SUBSIDY, RECIPIENT, TIP / 2n)]
    const burn = await burnOf([ID_1], [release(TX_1, BLOCK, releaseOf(ID_1, run))], fields)
    const { l1, clock, pass, record } = burn
    vi.setSystemTime(clock.now)
    l1.down.add(down)
    await pass()
    expect((await record()).phase).toBe("done")
    expect(outcomes(await record())).toEqual([{ kind: "unknown", l1TxHash: TX_1 }])

    l1.down.clear()
    await runSession(burn)
    expect(outcomes(await record())).toEqual([paidIn(TX_1)])
  })

  it("is given up in a session once its tries are spent, and tried again in the next", async () => {
    const burn = await endedUnread()
    const { l1, record } = burn
    l1.down.add("eth_getTransactionReceipt")
    const running = start(burn, burn)
    await letRun()
    l1.down.clear()
    await letRun()
    running.stop()
    expect(outcomes(await record())).toMatchObject([{ kind: "unknown" }])

    await runSession(burn)
    expect(outcomes(await record())).toEqual([paidIn(TX_1)])
  })

  it("is read at once, however many tries an earlier one took", async () => {
    const burn = await endedUnread()
    const { l1, record, store } = burn
    const ended = await record()
    l1.down.add("eth_getTransactionReceipt")
    const running = start(burn, burn)
    // The waits between five tries: 1, 2, 4 and 8 minutes. The last try finds it.
    await vi.advanceTimersByTimeAsync(7 * 60_000)
    l1.down.clear()
    await vi.advanceTimersByTimeAsync(8 * 60_000)
    expect(outcomes(await record())).toEqual([paidIn(TX_1)])

    const messages = [{ ...ended.messages[0], withdrawalId: ID_2 }]
    const other = { localId: "w2", l2TxHash: hash("22"), networkId: ended.networkId!, messages }
    l1.txs.push(release(TX_2, LATER, releaseOf(ID_2, usual)))
    await store.create({ ...ended, ...other })
    await vi.advanceTimersByTimeAsync(1_000)
    running.stop()
    expect(outcomes((await store.get("w2"))!)).toEqual([paidIn(TX_2)])
  })

  it("waits for the rails, and is not saved by a read that lost them", async () => {
    const burn = await endedUnread()
    const { l1, record } = burn
    const rails = later<TrackerRails | null>("withdrawalRails")
    const running = start(burn, burn, undefined, rails.service)
    await letRun()
    expect(outcomes(await record())).toEqual([{ kind: "unknown" }])

    let answer!: () => void
    vi.spyOn(l1.reader, "asset").mockReturnValueOnce(
      new Promise((resolve) => (answer = () => resolve(DAI))),
    )
    rails.ready(burn.rails)
    await letRun()
    rails.lose()
    answer()
    await letRun()
    expect(outcomes(await record())).toEqual([{ kind: "unknown" }])

    rails.ready(burn.rails)
    await letRun()
    running.stop()
    expect(outcomes(await record())).toEqual([paidIn(TX_1)])
  })

  it("is read though the rails could not be built at first, with nobody asking for them again", async () => {
    const burn = await endedUnread()
    let offline = true
    const running = start(burn, burn, async () => {
      if (!offline) return burn.rails
      offline = false
      throw new Error("offline")
    })
    await letRun()
    running.stop()
    expect(outcomes(await burn.record())).toEqual([paidIn(TX_1)])
  })

  it.each(["USDC", "USDT"] as const)(
    "ends a %s payout as the recovery it was, at the time it ended",
    async (output) => {
      const burn = await endedUnread(
        [ID_1],
        [release(TX_1, BLOCK, recovery(ID_1))],
        { stablecoinPayout: { output, minOut: "1", nonce: hash("0c") } },
        null,
      )
      const { endTime } = await burn.record()
      await runSession(burn)
      const reopened = await (await burn.open()).record()
      expect(reopened).toMatchObject({
        phase: "recovered",
        endTime,
        recoveryTxHash: TX_1,
        recoveryTarget: TARGET,
        messages: [{ outcome: recoveredIn(TX_1) }],
      })
    },
  )

  it.each([
    ["the ETH it bought", 1_600_000_000_000_000n],
    ["none, when the executor skipped the share", 0n],
  ])("comes with %s for a gas share, in one commit", async (_, wei) => {
    const run = [...(wei ? [unwrapped(wei)] : []), ...usual]
    const burn = await endedUnread(
      [ID_1],
      [release(TX_1, BLOCK, releaseOf(ID_1, run))],
      { stablecoinPayout: gasShare.payout },
      gasShare.request,
    )
    // The wallet closes as soon as it shows the release's tx.
    const { list } = burn.store
    list.subscribe(() => {
      if (list.get().records[0].messages[0].outcome?.l1TxHash)
        burn.backend.failing = { commits: true }
    })
    await runSession(burn)
    burn.backend.failing = {}
    expect(await (await burn.open()).record()).toMatchObject({
      messages: [{ outcome: paidIn(TX_1) }],
      stablecoinPayout: { ...gasShare.payout, gasDelivered: wei.toString() },
    })
  })

  it("is not saved by a session that closed as it was being saved", async () => {
    const burn = await endedUnread()
    const ended = await burn.record()
    const saved = burn.backend.get
    let letGo!: () => void
    const held = new Promise<void>((resolve) => (letGo = resolve))
    vi.spyOn(burn.backend, "get").mockImplementation(async (key) => {
      if (key.endsWith("/w1")) await held
      return saved(key)
    })
    const running = start(burn, burn)
    await vi.advanceTimersByTimeAsync(0)
    running.stop()
    letGo()
    await letRun()
    expect(await (await burn.open()).record()).toEqual(ended)
  })

  it("is still looked for minutes after the withdrawal ended", async () => {
    const burn = await endedUnread()
    burn.clock.now = (await burn.record()).endTime! + 10 * 60_000
    await runSession(burn)
    expect(outcomes(await burn.record())).toEqual([paidIn(TX_1)])
  })

  it("is still looked for on a rebuild that the wallet saw waiting for its release", async () => {
    const burn = await burnOf([ID_1], [], { rebuilt: true, startTimeEstimated: true })
    await burn.pass()
    burn.l1.txs.push(release(TX_1, BLOCK, releaseOf(ID_1, usual)))
    vi.spyOn(burn.l1.reader, "releasesOf").mockResolvedValueOnce([undefined])
    await burn.pass()
    expect(outcomes(await burn.record())).toEqual([{ kind: "unknown" }])
    vi.setSystemTime(burn.clock.now)
    await runSession(burn)
    expect(outcomes(await burn.record())).toEqual([paidIn(TX_1)])
  })

  it.each<[string, () => Promise<Burn>]>([
    [
      "years after the withdrawal ended",
      async () => {
        const burn = await endedUnread()
        burn.clock.now = (await burn.record()).endTime! + 2 * 365 * DAY_MS
        return burn
      },
    ],
    [
      "where its release was read, and does not say what it paid",
      async () => {
        const unreadable = release(TX_1, BLOCK, releaseOf(ID_1, [...usual].reverse()))
        const burn = await burnOf([ID_1], [unreadable])
        await burn.pass()
        expect(outcomes(await burn.record())).toEqual([{ kind: "unknown", ...placedIn(TX_1) }])
        burn.l1.txs.splice(0, 1, release(TX_1, BLOCK, releaseOf(ID_1, usual)))
        return burn
      },
    ],
    [
      "where the search it ended on had no better bound than a later one",
      () => endedUnread(undefined, undefined, { rebuilt: true, startTimeEstimated: true }),
    ],
  ])("is not looked for %s", async (_, end) => {
    const burn = await end()
    const ended = await burn.record()
    burn.l1.calls.length = 0
    await runSession(burn, await burn.open())
    expect(burn.l1.calls).toEqual([])
    expect(await (await burn.open()).record()).toEqual(ended)
  })
})
