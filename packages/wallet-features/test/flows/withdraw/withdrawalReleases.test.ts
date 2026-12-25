/** What a withdrawal's screens say became of each of its releases, read off its record alone. */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import {
  withdrawalRecord,
  type MessageOutcome,
  type WithdrawalMessage,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  recoveredShare,
  releaseRows,
  releaseTxs,
} from "../../../src/flows/withdraw/withdrawalReleases"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const [RECIPIENT, ELSEWHERE] = ["dd", "ee"].map(address)
const [RELEASE, SENT] = ["4e", "5e"].map(hash)
/** What each message takes from the balance, and what its release pays, in whole tokens. */
const AMOUNT = "125"
const PAYOUT = "124"

const waiting: WithdrawalMessage = { amount: AMOUNT, released: false }
const released = (outcome?: MessageOutcome): WithdrawalMessage => ({
  ...waiting,
  released: true,
  outcome,
})
const payout = { payout: PAYOUT, l1TxHash: RELEASE }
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
    amount: String(Number(AMOUNT) * messages.length),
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
    const rows = releaseRows(burn([waiting, paid, recovered]))
    expect(rows.map((row) => row.state)).toEqual(["releasing", "paid", "recovered"])
    expect(rows.map((row) => row.payout?.startsWith(PAYOUT))).toEqual([undefined, true, true])
    expect(rows.map((row) => row.recoveredTo)).toEqual([undefined, undefined, ELSEWHERE])
    expect(rows.every((row) => row.amount.startsWith(AMOUNT))).toBe(true)
  })

  it.each<[string, MessageOutcome | undefined]>([
    ["nobody read", undefined],
    ["whose receipt does not say", { kind: "unknown", l1TxHash: RELEASE }],
    ["only an older build summed", { kind: "unknown", ...payout }],
  ])("says a release %s was made, with no payout", (_, outcome) => {
    const [row] = releaseRows(burn([released(outcome), waiting]))
    expect(row).toMatchObject({ state: "released", payout: undefined })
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
    ["a relayer's, over the user's left pending", sent(paid, "pending"), { l1TxHash: RELEASE }],
    ["the user's where no release tx was read", sent(released(), "pending"), { userTxHash: SENT }],
  ])("shows %s", (_, message, txs) => {
    expect(releaseTxs(message)).toEqual(txs)
  })
})

describe("recoveredShare", () => {
  it.each<[string | undefined, WithdrawalMessage[]]>([
    [undefined, [paid, released(), waiting]],
    ["part", [paid, recovered]],
    ["all", [recovered, recovered]],
    ["all", [recovered]],
  ])("is %s", (share, messages) => {
    expect(recoveredShare({ messages })).toBe(share)
  })
})
