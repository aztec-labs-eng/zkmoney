// @vitest-environment node
/**
 * What L1 paid a withdrawal, and when: read off the release itself as the withdrawal ends, and off
 * the same release later where that read was cut short.
 */
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import { MAINNET_WETH } from "@obsidion/app-client/executors/stablecoin_withdrawal_quote.js"
import { MAINNET_USDC } from "@obsidion/l1-contracts/deposit_tokens.js"
import { StablecoinWithdrawalRoute } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { encodeEventTopics, getAddress, numberToHex, parseAbi, type Address, type Hex } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  addressOf,
  DAI,
  EXECUTED,
  EXECUTOR,
  FEE,
  paid,
  PAYOUT,
  PORTAL,
  RECIPIENT,
  recovered,
  RELAYER,
  releaseOf,
  requestFor,
  TIP,
  tipTo,
  transfer,
} from "../../../../sdk/test/utils/releaseReceipts.js"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { withdrawalReceived } from "../../../src/core/services/bridge/withdrawalAmounts"
import { startRuntime } from "../../../src/engine/runtime/runtime"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { withdrawTransitions } from "../../../src/engine/withdrawals/withdrawFunnelEvents"
import { withdrawalOutcomes } from "../../../src/engine/withdrawals/withdrawalOutcomes"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import { burnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  withdrawalStepper,
  type TrackerRails,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"
import { blockSeconds, l1Releases, type ReleaseTx } from "./l1Releases"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [BURN, ID_1, ID_2] = ["11", "1d", "2d"].map(hash)
const [TX_1, TX_2] = ["4e", "5e"].map(hash)
const BLOCK = 100n
const LATER = BLOCK + 7n
const SENT_AT = blockSeconds(BLOCK - 10n) * 1_000
const DAY_MS = 24 * 60 * 60 * 1_000
const SUBSIDY = addressOf("5b")
const TARGET = addressOf("c3")
const ADAPTER = addressOf("ad")
const SAVINGS = addressOf("5d")
const USDC = getAddress(MAINNET_USDC.toString())
const WETH = parseAbi(["event Withdrawal(address indexed src, uint256 wad)"])

/** What a recovery gets: it pays no tip. */
const RECOVERED = EXECUTED - FEE

const usual = [paid, tipTo(RELAYER)]
const release = (txHash: Hex, block: bigint, ...logs: ReleaseTx["logs"][]): ReleaseTx => ({
  txHash,
  block,
  logs: logs.flat(),
})
/** WETH the executor turned into ETH. */
const unwrapped = (wei: bigint) => ({
  address: getAddress(MAINNET_WETH.toString()),
  topics: encodeEventTopics({
    abi: WETH,
    eventName: "Withdrawal",
    args: { src: EXECUTOR },
  }) as ReleaseTx["logs"][number]["topics"],
  data: numberToHex(wei, { size: 32 }),
})
const recovery = (id: Hex, amount = RECOVERED, fee?: ReleaseTx["logs"]) => [
  ...releaseOf(id, [transfer(EXECUTOR, TARGET, amount)], { fee }),
  recovered(id, TARGET, amount),
]
const placedIn = (txHash: Hex) => ({ l1TxHash: txHash, releasedIn: expect.anything() })
const paidIn = (txHash: Hex) => ({
  kind: "paid",
  beneficiary: RECIPIENT,
  payout: PAYOUT.toString(),
  ...placedIn(txHash),
})
const recoveredIn = (txHash: Hex, amount = RECOVERED) => ({
  kind: "recovered",
  beneficiary: TARGET,
  payout: amount.toString(),
  ...placedIn(txHash),
})

/** A burn of `ids` that L1 released in `txs`, waiting for the wallet to see it. */
async function burnOf(
  ids: readonly Hex[],
  txs: ReleaseTx[],
  { asset, ...fields }: Partial<WithdrawalBurnFields> & { asset?: Address } = {},
  request: Hex | null = requestFor(),
) {
  const backend = memoryBackend()
  const l1 = l1Releases(txs, asset)
  const clock = { now: SENT_AT + DAY_MS }
  /** The wallet as it opens on what the backend holds. */
  const open = async () => {
    const now = () => clock.now
    const db = openDatabase(backend)
    const store = createWithdrawals({ db, now })
    await store.all()
    const rails: TrackerRails = {
      deployment: { portal: PORTAL, l2Token: hash("0b") },
      finalizationReader: l1.reader,
      dai: DAI,
      executorSubsidy: async () => {
        if (l1.down.has("subsidy")) throw new Error("rpc down")
        return SUBSIDY
      },
    }
    const node = {
      getTxReceipt: async () => ({ status: TxStatus.PROVEN }),
    } as unknown as WithdrawalTrackerNode
    const live = memoryStore<ReadonlySet<string>>(new Set()).readonly
    /** A session's reads of the outcomes its withdrawals ended without. */
    const session = () =>
      startRuntime([withdrawalOutcomes({ db, store, rails: async () => rails, now })], {
        db,
        milestones: { after: async () => true, reached: () => true },
        visible: memoryStore(true).readonly,
        pace: createPace(),
        now,
        sinceLoad: now,
      })
    return {
      store,
      session,
      pass: withdrawalStepper(store, { ...rails, db, node, live }, now),
      record: async () => (await store.get("w1"))!,
    }
  }
  const wallet = await open()
  const record = withdrawalRecord({
    localId: "w1",
    networkId: "0xnet",
    phase: "finalizing_l1",
    l2TxHash: BURN,
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    relayerTip: TIP.toString(),
    startTime: SENT_AT,
    deployment: { portal: PORTAL, l2Token: hash("0b"), executor: EXECUTOR },
    ...fields,
  })
  await wallet.store.create({
    ...record,
    messages: ids.map((withdrawalId) => ({
      amount: "1",
      withdrawalId,
      ...(request ? { finalizationRequest: request } : {}),
      released: false,
    })),
  })
  return { ...wallet, l1, clock, backend, open }
}

const outcomes = (record: WithdrawalRecord) => record.messages.map((m) => m.outcome)
const received = (record: WithdrawalRecord) => withdrawalReceived(record)?.atomic

describe("a withdrawal L1 released", () => {
  it("counts each of two releases in one tx once, whatever else the tx paid the recipient", async () => {
    const { pass, record } = await burnOf(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual), releaseOf(ID_2, usual), [paid])],
    )
    await pass()
    const ended = await record()
    expect(ended.phase).toBe("done")
    expect(outcomes(ended)).toEqual([paidIn(TX_1), paidIn(TX_1)])
    expect(received(ended)).toBe(2n * PAYOUT)
  })

  it.each([
    { tip: "the tip", extra: [] },
    { tip: "the tip and its gas subsidy", extra: [transfer(SUBSIDY, RECIPIENT, TIP / 2n)] },
  ])("leaves out $tip where the recipient released it", async ({ extra }) => {
    const run = [paid, tipTo(RECIPIENT), ...extra]
    const { pass, record } = await burnOf([ID_1], [release(TX_1, BLOCK, releaseOf(ID_1, run))])
    await pass()
    expect(outcomes(await record())).toEqual([paidIn(TX_1)])
    expect(received(await record())).toBe(PAYOUT)
  })

  it("names who a recovered release paid beside a paid one, and shows no received total", async () => {
    const { pass, record } = await burnOf(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual)), release(TX_2, LATER, recovery(ID_2))],
    )
    await pass()
    const ended = await record()
    expect(ended.phase).toBe("done")
    expect(outcomes(ended)).toEqual([paidIn(TX_1), recoveredIn(TX_2)])
    expect(received(ended)).toBeUndefined()
  })

  it.each([
    ["its one release was, and names where to", [ID_1], TARGET],
    ["every release was, each naming its own", [ID_1, ID_2], undefined],
  ])("ends recovered where %s", async (_, ids, recoveryTarget) => {
    const { pass, record } = await burnOf(ids, [
      release(
        TX_1,
        BLOCK,
        ids.flatMap((id) => recovery(id)),
      ),
    ])
    await pass()
    const ended = await record()
    expect(ended.phase).toBe("recovered")
    expect(ended.recoveryTarget).toBe(recoveryTarget)
    expect(outcomes(ended)).toEqual(ids.map(() => recoveredIn(TX_1)))
    expect(received(ended)).toBeUndefined()
  })

  it("keeps a recovery and the phase it ends in through one commit", async () => {
    const { store, backend, pass, open } = await burnOf(
      [ID_1],
      [release(TX_1, BLOCK, recovery(ID_1))],
    )
    // The wallet closes as soon as it shows the release's tx.
    store.list.subscribe(() => {
      const [shown] = store.list.get().records
      if (shown?.messages[0].outcome?.l1TxHash) backend.failing = { commits: true }
    })
    await pass()

    backend.failing = {}
    const reopened = await (await open()).record()
    expect(reopened).toMatchObject({ phase: "recovered", recoveryTarget: TARGET })
    expect(outcomes(reopened)).toEqual([recoveredIn(TX_1)])
  })

  it("reads no recovery in a log that no release of the withdrawal made", async () => {
    const { pass, record } = await burnOf(
      [ID_1],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual), [recovered(ID_1, TARGET, RECOVERED)])],
    )
    await pass()
    const ended = await record()
    expect(ended.phase).toBe("done")
    expect(ended.recoveryTxHash).toBeUndefined()
    expect(outcomes(ended)).toEqual([paidIn(TX_1)])
  })

  it("shows no received total while one release does not say what it paid", async () => {
    const unreadable = releaseOf(ID_2, [tipTo(RELAYER), paid])
    const { pass, record } = await burnOf(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual)), release(TX_2, LATER, unreadable)],
    )
    await pass()
    const ended = await record()
    expect(ended.phase).toBe("done")
    expect(outcomes(ended)).toEqual([paidIn(TX_1), { kind: "unknown", ...placedIn(TX_2) }])
    expect(received(ended)).toBeUndefined()
  })

  const VAULT_MOVE = {
    recipient: EXECUTOR,
    vaultMove: { holdingId: "fea-vault", nonce: hash("0a") },
  } as const
  it.each<[string, Parameters<typeof burnOf>[2], ReleaseTx["logs"], object]>([
    [
      "what a Savings move paid in DAI out of the savings token",
      { asset: SAVINGS, skyMove: { direction: "out" } as WithdrawalRecord["skyMove"] },
      [
        transfer(PORTAL, EXECUTOR, EXECUTED, SAVINGS),
        ...releaseOf(ID_1, [tipTo(RELAYER), paid], { fee: [] }).slice(1),
      ],
      { phase: "done", outcome: paidIn(TX_1) },
    ],
    [
      "no payout of a vault move, whose funds stay in its route",
      VAULT_MOVE,
      releaseOf(ID_1, [tipTo(RELAYER), transfer(ADAPTER, EXECUTOR, PAYOUT)], { fee: [] }),
      { phase: "done", outcome: { kind: "unknown", ...placedIn(TX_1) } },
    ],
    [
      "who a vault move's recovery account sent its funds to",
      VAULT_MOVE,
      recovery(ID_1, EXECUTED, []),
      { phase: "recovered", outcome: recoveredIn(TX_1, EXECUTED) },
    ],
  ])("reads %s", async (_, fields, logs, ended) => {
    const { pass, record } = await burnOf([ID_1], [release(TX_1, BLOCK, logs)], fields)
    await pass()
    const { phase, messages } = await record()
    expect({ phase, outcome: messages[0].outcome }).toEqual(ended)
  })

  it.each([
    ["its request names", requestFor(StablecoinWithdrawalRoute.USDC)],
    ["its record names, where it kept no request", null],
  ])("reads a swapped payout in the token %s", async (_, request) => {
    const bought = PAYOUT / 2n
    const run = [transfer(EXECUTOR, ADAPTER, PAYOUT), transfer(ADAPTER, RECIPIENT, bought, USDC)]
    const { pass, record } = await burnOf(
      [ID_1],
      [release(TX_1, BLOCK, releaseOf(ID_1, [...run, tipTo(RELAYER)]))],
      { stablecoinPayout: { output: "USDC", minOut: "1", nonce: hash("0c") } },
      request,
    )
    await pass()
    const decimals = stablecoinPayoutDecimals("USDC")
    expect(withdrawalReceived(await record())).toEqual({ atomic: bought, decimals })
  })

  it.each([
    ["the ETH it bought", 1_600_000_000_000_000n],
    ["none, when the executor skipped the share", 0n],
  ])("ends with %s for its gas share, once its receipt can be read", async (_, wei) => {
    const stablecoinPayout = {
      output: "DAI",
      minOut: "0",
      daiForGas: "5",
      nonce: hash("0c"),
    } as const
    const { l1, pass, record } = await burnOf(
      [ID_1],
      [release(TX_1, BLOCK, releaseOf(ID_1, [...(wei ? [unwrapped(wei)] : []), ...usual]))],
      { stablecoinPayout },
      requestFor(StablecoinWithdrawalRoute.DAI),
    )
    l1.down.add("eth_getTransactionReceipt")
    await pass()
    const waiting = await record()
    expect(waiting.phase).toBe("finalizing_l1")
    expect(waiting.unspentAt, "a spent burn is never read unspent").toBeUndefined()

    l1.down.clear()
    await pass()
    expect(await record()).toMatchObject({
      phase: "done",
      stablecoinPayout: { ...stablecoinPayout, gasDelivered: wei.toString() },
    })
  })

  it("reads every outcome where the wallet closed right after the last release", async () => {
    const { l1, pass, record, open } = await burnOf(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual)), release(TX_2, LATER, releaseOf(ID_2, usual))],
    )
    l1.down.add("eth_getLogs")
    await pass()
    expect((await record()).messages.map((m) => m.released)).toEqual([true, true])

    l1.down.clear()
    const later = await open()
    await later.pass()
    expect(outcomes(await later.record())).toEqual([paidIn(TX_1), paidIn(TX_2)])
  })
})

describe("when a withdrawal ended", () => {
  it.each([
    ["the burn's order", [ID_1, ID_2]],
    ["reverse", [ID_2, ID_1]],
  ])("is the time of its last release on L1, released in %s", async (_, [first, last]) => {
    const { pass, record } = await burnOf(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(first, usual)), release(TX_2, LATER, releaseOf(last, usual))],
    )
    await pass()
    expect((await record()).endTime).toBe(blockSeconds(LATER) * 1_000)
  })

  it.each<[string, Partial<WithdrawalBurnFields>, (seenAt: number) => number]>([
    ["when the wallet saw it end", {}, (seenAt) => seenAt],
    ["its burn's time, on a record rebuilt from history", { rebuilt: true }, () => SENT_AT],
  ])("is %s where L1 gives no time", async (_, fields, expected) => {
    const { l1, clock, pass, record } = await burnOf(
      [ID_1],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual))],
      fields,
    )
    l1.down.add("eth_getBlockByNumber")
    await pass()
    expect(await record()).toMatchObject({ phase: "done", endTime: expected(clock.now) })
  })

  it("is when the wallet saw it end where L1 shows only some of its releases", async () => {
    const { l1, clock, pass, record } = await burnOf(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual)), release(TX_2, LATER, releaseOf(ID_2, usual))],
    )
    const placed = { txHash: TX_1, blockNumber: BLOCK, logIndex: 4 }
    vi.spyOn(l1.reader, "releasesOf").mockResolvedValueOnce([placed, undefined])
    await pass()
    expect(await record()).toMatchObject({ phase: "done", endTime: clock.now })
  })
})

describe("the L1 wait a withdrawal reports", () => {
  it.each([
    ["the time from the wait to the release", true],
    ["none, where the release came before the wallet saw the wait", false],
  ])("is %s", async (_, sawTheWait) => {
    const { l1, clock, pass, record } = await burnOf([ID_1], [], { phase: "awaiting_proven" })
    const waitedFrom = (clock.now = blockSeconds(BLOCK) * 1_000)
    if (sawTheWait) await pass()
    l1.txs.push(release(TX_1, LATER, releaseOf(ID_1, usual)))
    clock.now += DAY_MS
    await pass()
    const { events } = withdrawTransitions([await record()], { w1: "finalizing_l1" })
    expect(events).toMatchObject([
      {
        event: "withdraw_finalized",
        props: { l1_wait_ms: sawTheWait ? blockSeconds(LATER) * 1_000 - waitedFrom : undefined },
      },
    ])
  })
})

describe("an outcome a withdrawal ended without", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** A withdrawal that ended while L1 showed it spent and no node held its release's log. */
  async function endedUnread() {
    const burn = await burnOf([ID_1], [release(TX_1, BLOCK, releaseOf(ID_1, usual))])
    vi.setSystemTime(burn.clock.now)
    vi.spyOn(burn.l1.reader, "releasesOf").mockResolvedValueOnce([undefined])
    await burn.pass()
    const ended = await burn.record()
    expect(ended.phase).toBe("done")
    expect(outcomes(ended)).toEqual([{ kind: "unknown" }])
    return burn
  }
  /** Lets a session run through every retry its bound allows. */
  const letRun = () => vi.advanceTimersByTimeAsync(DAY_MS)

  it("is read in the next session once L1 shows it, and changes nothing else", async () => {
    const { l1, record, open } = await endedUnread()
    vi.spyOn(l1.reader, "releasesOf").mockResolvedValueOnce([undefined])
    const ended = await record()
    const later = await open()
    const running = later.session()
    await letRun()
    running.stop()
    expect(await later.record()).toEqual({
      ...ended,
      messages: [{ ...ended.messages[0], outcome: paidIn(TX_1) }],
    })
  })

  it("is read of every withdrawal that ended without one", async () => {
    const { l1, store, record, session } = await endedUnread()
    const ended = await record()
    const others = ["3d", "4d", "5e", "6d", "7d"].map(hash)
    for (const [i, withdrawalId] of others.entries()) {
      const [localId, l2TxHash] = [`other${i}`, hash(`2${i}`)]
      const messages = [{ ...ended.messages[0], withdrawalId }]
      await store.create({ ...ended, networkId: ended.networkId!, localId, l2TxHash, messages })
      l1.txs.push(release(withdrawalId, LATER + BigInt(i), releaseOf(withdrawalId, usual)))
    }
    const running = session()
    await letRun()
    running.stop()
    const { records } = store.list.get()
    expect(records.flatMap(outcomes).map((outcome) => outcome?.kind)).toEqual(
      [ID_1, ...others].map(() => "paid"),
    )
  })

  it("is read from the release tx an older build kept, wherever the search looks", async () => {
    const { l1, store, record, session } = await endedUnread()
    const outcome = { kind: "unknown", l1TxHash: TX_1, payout: "1" } as const
    const seen = burnSeen(await record())
    await store.apply("w1", { type: "messageOutcome", withdrawalId: ID_1, outcome, ...seen })
    l1.down.add("eth_getLogs")
    const running = session()
    await letRun()
    running.stop()
    expect(outcomes(await record())).toEqual([paidIn(TX_1)])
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
    const { l1, clock, pass, record, session } = await burnOf(
      [ID_1],
      [release(TX_1, BLOCK, releaseOf(ID_1, run))],
      fields,
    )
    vi.setSystemTime(clock.now)
    l1.down.add(down)
    await pass()
    expect((await record()).phase).toBe("done")
    expect(outcomes(await record())).toEqual([{ kind: "unknown", l1TxHash: TX_1 }])

    l1.down.clear()
    const running = session()
    await letRun()
    running.stop()
    expect(outcomes(await record())).toEqual([paidIn(TX_1)])
  })

  it("is given up in a session once its tries are spent, and tried again in the next", async () => {
    const { l1, record, session } = await endedUnread()
    l1.down.add("eth_getTransactionReceipt")
    const running = session()
    await letRun()
    l1.down.clear()
    await letRun()
    running.stop()
    expect(outcomes(await record())).toMatchObject([{ kind: "unknown" }])

    const next = session()
    await letRun()
    next.stop()
    expect(outcomes(await record())).toEqual([paidIn(TX_1)])
  })

  it("is not looked for a week after the withdrawal ended", async () => {
    const { clock, l1, record, session } = await endedUnread()
    clock.now += 7 * DAY_MS
    l1.calls.length = 0
    const running = session()
    await letRun()
    running.stop()
    expect(l1.calls).toEqual([])
    expect(outcomes(await record())).toEqual([{ kind: "unknown" }])
  })
})
