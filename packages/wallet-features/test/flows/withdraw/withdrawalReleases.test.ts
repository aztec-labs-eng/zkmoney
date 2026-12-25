/** What a withdrawal's screens say became of it and of each of its releases, read off its record. */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import {
  withdrawalRecord,
  type MessageOutcome,
  type WithdrawalMessage,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { bridgeOutDecimals } from "../../../src/flows/withdraw/bridgeOutQuote"
import type { WithdrawPlan, WithdrawRoute } from "../../../src/flows/withdraw/withdrawQuoteView"
import {
  recoveredShare,
  releaseRows,
  releaseTxs,
  selectWithdrawalBreakdown,
  selectWithdrawalCompletion,
} from "../../../src/flows/withdraw/withdrawalReleases"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const [RECIPIENT, ELSEWHERE] = ["dd", "ee"].map(address)
const [RELEASE, SENT] = ["4e", "5e"].map(hash)
/** What each message takes from the balance, its planned fee, and what its release pays, in whole tokens. */
const AMOUNT = "125"
const FEE = "2"
const PAYOUT = "124"
/** What a burn of one is planned to pay. */
const PLANNED = String(BigInt(AMOUNT) - BigInt(FEE))

const waiting: WithdrawalMessage = { amount: AMOUNT, released: false }
const released = (outcome?: MessageOutcome): WithdrawalMessage => ({
  ...waiting,
  released: true,
  outcome,
})
const payout = { payout: PAYOUT, l1TxHash: RELEASE }
/** As the tracker leaves a release while another of the burn's is still to come. */
const unread = released({ kind: "unknown" })
const paid = released({ kind: "paid", beneficiary: RECIPIENT, ...payout })
const recovered = released({ kind: "recovered", beneficiary: ELSEWHERE, ...payout })
const sent = (message: WithdrawalMessage, state: "pending" | "succeeded" | "failed") => ({
  ...message,
  manualRelease: { hash: SENT, state },
})

const burn = (
  messages: WithdrawalMessage[],
  phase: WithdrawalRecord["phase"] = "finalizing_l1",
): WithdrawalRecord => ({
  ...withdrawalRecord({
    localId: "wdraw_1",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: String(BigInt(AMOUNT) * BigInt(messages.length)),
    relayerTip: String(BigInt(FEE) * BigInt(messages.length)),
    tokenSymbol: "DAI",
    tokenDecimals: 0,
    phase,
    startTime: 1_000,
    l2TxHash: hash("0a"),
  }),
  messages,
})

describe("releaseRows", () => {
  it("says of each release what became of it, what it paid and who took it, in the burn's order", () => {
    const rows = releaseRows(burn([unread, paid, recovered], "done"))
    expect(rows.map((row) => row.state)).toEqual(["released", "paid", "recovered"])
    expect(rows.map((row) => row.payout?.startsWith(PAYOUT))).toEqual([undefined, true, true])
    expect(rows.map((row) => row.recoveredTo)).toEqual([undefined, undefined, ELSEWHERE])
    expect(rows.every((row) => row.amount.startsWith(AMOUNT))).toBe(true)
  })

  it.each<[string, MessageOutcome | undefined]>([
    ["nobody read", undefined],
    ["whose receipt does not say", { kind: "unknown", l1TxHash: RELEASE }],
    ["only an older build summed", { kind: "unknown", ...payout }],
  ])("says a release %s was made, with no payout", (_, outcome) => {
    const [row] = releaseRows(burn([released(outcome), paid], "done"))
    expect(row).toMatchObject({ state: "released", payout: undefined })
  })

  it.each<[WithdrawalRecord["phase"], WithdrawalMessage[], string[]]>([
    ["finalizing_l1", [unread, waiting], ["released", "releasing"]],
    ["submitting", [unread, waiting], ["released", "releasing"]],
    ["submitting", [unread, unread], ["released", "released"]],
  ])("lists the releases L1 shows of a burn still %s", (phase, messages, states) => {
    expect(releaseRows(burn(messages, phase)).map((row) => row.state)).toEqual(states)
  })

  it("never says the user's release is on its way while nothing says it landed", () => {
    const said = (message: WithdrawalMessage) => releaseRows(burn([message, waiting]))[0].status
    expect(said(sent(waiting, "pending"))).toBe(said(waiting))
    expect(said(sent(waiting, "failed"))).toBe(said(waiting))
    expect(said(sent(waiting, "succeeded"))).not.toBe(said(waiting))
  })

  it.each<[string, WithdrawalRecord]>([
    ["of one message", burn([paid], "done")],
    ["not mined yet", burn([waiting, waiting], "submitting")],
    ["that failed", burn([waiting, waiting], "failed")],
  ])("is empty for a burn %s", (_, record) => {
    expect(releaseRows(record)).toEqual([])
  })
})

describe("releaseTxs", () => {
  it.each<[string, WithdrawalMessage, ReturnType<typeof releaseTxs>]>([
    ["the user's while it may yet land", sent(waiting, "pending"), { userTxHash: SENT }],
    ["the user's once it landed", sent(waiting, "succeeded"), { userTxHash: SENT }],
    ["none for one that reverted", sent(waiting, "failed"), {}],
    ["a relayer's, over the user's that reverted", sent(paid, "failed"), { l1TxHash: RELEASE }],
    [
      "a relayer's, beside the user's left pending",
      sent(paid, "pending"),
      { l1TxHash: RELEASE, userTxHash: SENT },
    ],
    [
      "one tx once where the user's left pending is the release",
      { ...paid, manualRelease: { hash: hash("4E"), state: "pending" } },
      { l1TxHash: RELEASE },
    ],
    ["the user's where no release tx was read", sent(released(), "pending"), { userTxHash: SENT }],
  ])("shows %s", (_, message, txs) => {
    expect(releaseTxs(message)).toEqual(txs)
  })
})

describe("recoveredShare", () => {
  it.each<[string | undefined, WithdrawalMessage[]]>([
    [undefined, [paid, unread]],
    ["part", [paid, recovered]],
    ["all", [recovered, recovered]],
    ["all", [recovered]],
  ])("is %s", (share, messages) => {
    expect(recoveredShare({ messages })).toBe(share)
  })
})

describe("selectWithdrawalBreakdown", () => {
  it("names what arrived, and else the net the burn was planned to pay", () => {
    const received = { fee: FEE, net: PAYOUT, received: true }
    const planned = { fee: FEE, net: PLANNED, received: false }
    expect(selectWithdrawalBreakdown(burn([paid], "done"), undefined)).toEqual(received)
    expect(selectWithdrawalBreakdown(burn([unread], "done"), undefined)).toEqual(planned)
    expect(selectWithdrawalBreakdown(burn([waiting]), undefined)).toEqual(planned)
  })

  it.each<[string, WithdrawalRecord, WithdrawalRecord["intent"]?]>([
    ["part of which was recovered", burn([paid, recovered], "done")],
    ["that was recovered", burn([recovered], "recovered")],
    ["that failed", burn([waiting], "failed")],
    ["that arrives in another coin", { ...burn([paid], "done"), swapOutput: "USDC" }],
    ["with no fee on its record", { ...burn([paid], "done"), relayerTip: undefined }],
    ["that upgrades the wallet", burn([paid], "done"), "migration"],
    ["that registers a name", burn([paid], "done"), "registration"],
  ])("names no fee and no net for a withdrawal %s", (_, record, intent) => {
    expect(selectWithdrawalBreakdown(record, intent)).toBeUndefined()
  })
})

describe("selectWithdrawalCompletion", () => {
  const BRIDGE = { token: "USDC" as const, chainId: 8453 }
  const quote = { relayerTip: 0n, amountOut: 0n, decimals: 0, floorAtomic: 0n, proverTip: 0n }
  const ROUTES: Record<WithdrawRoute["kind"], WithdrawRoute> = {
    direct: { kind: "direct" } as WithdrawRoute,
    swap: { kind: "swap", quote },
    bridge: {
      kind: "bridge",
      choice: { token: BRIDGE.token, chain: { chainId: BRIDGE.chainId } },
    } as WithdrawRoute,
  }
  const plan = (kind: WithdrawRoute["kind"], gasAtomic = 0n): WithdrawPlan => ({
    recipient: RECIPIENT,
    chainId: 1,
    coin: "DAI",
    amountAtomic: BigInt(AMOUNT),
    gasAtomic,
    burnAtomic: BigInt(AMOUNT),
    receivedAtomic: BigInt(PLANNED),
    receivedDecimals: 0,
    speed: "standard",
    proverTip: 0n,
    route: ROUTES[kind],
    fresh: false,
  })
  const arrived = { ended: true, atomic: BigInt(PAYOUT), decimals: 0, estimated: false }
  const quoted = { atomic: BigInt(PLANNED), decimals: 0, estimated: true }

  it("names what a direct withdrawal's release paid, and else the quote", () => {
    const direct = plan("direct")
    expect(selectWithdrawalCompletion(burn([paid], "done"), direct)).toEqual(arrived)
    expect(selectWithdrawalCompletion(burn([unread], "done"), direct)).toEqual({
      ...quoted,
      ended: true,
    })
    expect(selectWithdrawalCompletion(burn([waiting]), direct)).toEqual({ ...quoted, ended: false })
    expect(selectWithdrawalCompletion(undefined, direct)).toEqual({ ...quoted, ended: false })
  })

  it("ends a direct withdrawal a recovery took, and says how much of it", () => {
    const direct = plan("direct")
    const part = selectWithdrawalCompletion(burn([paid, recovered], "done"), direct)
    expect(part).toMatchObject({ ended: true, recovered: "part" })
    const all = selectWithdrawalCompletion(burn([recovered], "recovered"), direct)
    expect(all).toMatchObject({ ended: true, recovered: "all" })
    // A swap's recovery is told on its detail sheet.
    const swap = selectWithdrawalCompletion(burn([recovered], "recovered"), plan("swap"))
    expect(swap.ended).toBe(false)
    expect(swap.recovered).toBeUndefined()
  })

  it("names what a bridge's fill paid, in the coin's decimals there", () => {
    const FILLED = "7"
    const bridgeOut = { filledAmount: FILLED } as WithdrawalRecord["bridgeOut"]
    const record = { ...burn([unread], "done"), bridgeOut }
    expect(selectWithdrawalCompletion(record, plan("bridge"))).toMatchObject({
      atomic: BigInt(FILLED),
      decimals: bridgeOutDecimals(BRIDGE.token, BRIDGE.chainId),
      estimated: false,
    })
    expect(selectWithdrawalCompletion(burn([unread], "done"), plan("bridge"))).toMatchObject(quoted)
  })

  it("names a payout's gas share as the release swapped it, and what arrived if it did not", () => {
    const GAS = 5n
    const WEI = "9"
    const payoutOf = (gasDelivered?: string) => {
      const stablecoinPayout = { output: "DAI", minOut: "0", nonce: RELEASE, gasDelivered } as const
      const record = { ...burn([paid], "done"), stablecoinPayout }
      return selectWithdrawalCompletion(record, plan("swap", GAS))
    }
    expect(payoutOf()).toMatchObject({ ...quoted, gas: "quoted" })
    expect(payoutOf(WEI)).toMatchObject({ ...quoted, gas: BigInt(WEI) })
    expect(payoutOf("0")).toMatchObject({
      atomic: BigInt(PAYOUT),
      estimated: false,
      gas: "skipped",
    })
  })
})
