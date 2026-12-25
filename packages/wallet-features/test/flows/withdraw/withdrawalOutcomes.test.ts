/** What the Task reads, after a withdrawal ended, of releases nobody could read as it did. */
import {
  burnSeen,
  fixed,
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
import { withdrawalOutcomes } from "../../../src/flows/withdraw/withdrawalOutcomes"

type Burn = Awaited<ReturnType<typeof burnOf>>

/** A session of `burn`'s wallet, as it was opened, with the Task alone. */
function start(
  { rails, clock }: Burn,
  { db, store }: Pick<Burn, "db" | "store">,
  service: Service<TrackerRails | null> = fixed("withdrawalRails", rails),
) {
  const now = () => clock.now
  return startRuntime([withdrawalOutcomes({ db, store, rails: service, now })], {
    db,
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now,
    sinceLoad: now,
  })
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
  /** Saves the release tx an older build kept of each of the messages `ids`. */
  async function keepTx({ store, record }: Burn, txHash: Hex, ...ids: Hex[]) {
    const outcome = { kind: "unknown", l1TxHash: txHash, payout: "1" } as const
    const seen = burnSeen(await record())
    for (const withdrawalId of ids)
      await store.apply("w1", { type: "messageOutcome", withdrawalId, outcome, ...seen })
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

  it("is read of every withdrawal that ended without one", async () => {
    const burn = await endedUnread()
    const { l1, store, record } = burn
    const ended = await record()
    const others = ["3d", "4d", "5e", "6d", "7d"].map(hash)
    for (const [i, withdrawalId] of others.entries()) {
      const [localId, l2TxHash] = [`other${i}`, hash(`2${i}`)]
      const messages = [{ ...ended.messages[0], withdrawalId }]
      await store.create({ ...ended, networkId: ended.networkId!, localId, l2TxHash, messages })
      l1.txs.push(release(withdrawalId, LATER + BigInt(i), releaseOf(withdrawalId, usual)))
    }
    await runSession(burn)
    const { records } = store.list.get()
    expect(records.flatMap(outcomes).map((outcome) => outcome?.kind)).toEqual(
      [ID_1, ...others].map(() => "paid"),
    )
  })

  it("is read from the release tx an older build kept, once for every release in it", async () => {
    const burn = await endedUnread(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual), releaseOf(ID_2, usual))],
    )
    await keepTx(burn, TX_1, ID_1, ID_2)
    burn.l1.down.add("eth_getLogs")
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
    await keepTx(burn, TX_1, ID_1)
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
    await keepTx(burn, TX_1, ID_1)
    burn.l1.txs.splice(0, 1, release(TX_1, BLOCK, [paid]), release(TX_2, LATER, recovery(ID_1)))
    await runSession(burn)
    expect(outcomes(await burn.record())).toEqual([recoveredIn(TX_2)])
  })

  it.each<[string, string, Partial<WithdrawalBurnFields>]>([
    ["the subsidy that also paid the recipient is known", "subsidy", {}],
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

  it("waits for the rails, and is not saved by a read that lost them", async () => {
    const burn = await endedUnread()
    const { l1, record } = burn
    const rails = later<TrackerRails | null>("withdrawalRails")
    const running = start(burn, burn, rails.service)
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

  it("is not looked for a week after the withdrawal ended", async () => {
    const burn = await endedUnread()
    const { clock, l1, record } = burn
    clock.now += 7 * DAY_MS
    l1.calls.length = 0
    await runSession(burn)
    expect(l1.calls).toEqual([])
    expect(outcomes(await record())).toEqual([{ kind: "unknown" }])
  })
})
