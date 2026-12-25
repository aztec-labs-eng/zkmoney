// @vitest-environment node
/** What L1 paid a withdrawal, and when, as the tracker reads it off the releases it settles on. */
import { MAINNET_USDC } from "@obsidion/l1-contracts/deposit_tokens.js"
import { StablecoinWithdrawalRoute } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { getAddress } from "viem"
import { describe, expect, it, vi } from "vitest"
import { blockSeconds, type ReleaseTx } from "../../../../sdk/test/utils/l1Releases.js"
import {
  addressOf,
  EXECUTED,
  EXECUTOR,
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
import { withdrawTransitions } from "../../../src/engine/withdrawals/withdrawFunnelEvents"
import type { WithdrawalBurnFields } from "../../../src/engine/withdrawals/withdrawalRecord"
import {
  BLOCK,
  burnOf,
  DAY_MS,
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
  SENT_AT,
  SUBSIDY,
  TARGET,
  TX_1,
  TX_2,
  unwrapped,
  usual,
} from "./releasedBurn"

const ADAPTER = addressOf("ad")
const SAVINGS = addressOf("5d")
const USDC = getAddress(MAINNET_USDC.toString())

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
      [release(TX_1, BLOCK, releaseOf(ID_1, usual), [recovered(ID_1, TARGET, PAYOUT)])],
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

describe("the release a withdrawal settles on", () => {
  it.each<[string, Partial<WithdrawalBurnFields>, bigint]>([
    ["from its burn's time, however far L1 is past it", {}, BLOCK + 2n * LOOKBACK],
    [
      "as far back as the reader looks, where a rebuild dated the burn after it",
      { rebuilt: true, startTime: blockSeconds(LATER) * 1_000, startTimeEstimated: true },
      LATER,
    ],
  ])("is searched for %s", async (_, fields, head) => {
    const { pass, record } = await burnOf(
      [ID_1],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual)), release(TX_2, head, [paid])],
      { ...fields, maxLookbackBlocks: LOOKBACK },
    )
    await pass()
    const ended = await record()
    expect(outcomes(ended)).toEqual([paidIn(TX_1)])
    expect(ended.endTime).toBe(blockSeconds(BLOCK) * 1_000)
  })

  it.each([
    ["has no receipt", []],
    ["ran again without it", [release(TX_1, BLOCK, [paid])]],
  ])("is none that a reorg took from its tx as it was read: the tx %s", async (_, left) => {
    const { l1, pass, record } = await burnOf(
      [ID_1],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual))],
    )
    const search = l1.reader.releasesOf.bind(l1.reader)
    vi.spyOn(l1.reader, "releasesOf").mockImplementationOnce(async (...asked) => {
      const found = await search(...asked)
      l1.txs.splice(0, 1, ...left, release(TX_2, LATER, recovery(ID_1)))
      return found
    })
    await pass()
    expect((await record()).phase).toBe("finalizing_l1")

    await pass()
    const ended = await record()
    expect(ended).toMatchObject({ phase: "recovered", endTime: blockSeconds(LATER) * 1_000 })
    expect(outcomes(ended)).toEqual([recoveredIn(TX_2)])
  })

  it("waits for the receipt of every other release of its burn", async () => {
    const { l1, pass, record } = await burnOf(
      [ID_1, ID_2],
      [release(TX_1, BLOCK, releaseOf(ID_1, usual)), release(TX_2, LATER, releaseOf(ID_2, usual))],
    )
    l1.down.add(TX_2)
    await pass()
    expect((await record()).phase).toBe("finalizing_l1")

    l1.down.clear()
    await pass()
    const ended = await record()
    expect(ended.phase).toBe("done")
    expect(outcomes(ended)).toEqual([paidIn(TX_1), paidIn(TX_2)])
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
    l1.down.add("blockTimeMs")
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
