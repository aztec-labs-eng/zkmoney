// @vitest-environment node
import {
  planPreauthorizedMoves,
  type MoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { FundingAmount, SpendShape } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  chainFacts,
  savingsMoving,
  savingsState,
  withdrawalInFlight,
} from "../../../src/flows/backupPasskey/backupPasskeyFacts"

/** A Savings move in from a Sky escrow, burned and waiting for its deposit. */
const move = (over: Partial<MoveRecord> = {}): MoveRecord =>
  ({
    id: "m1",
    holdingId: "fea-sky",
    rail: "skyEscrow",
    escrow: { factory: `0x${"fa".repeat(20)}`, address: `0x${"e1".repeat(20)}`, tip: 0n },
    direction: "in",
    amount: 10n ** 18n,
    withdrawalLocalId: "w1",
    nonce: "0x02",
    recipientCommitment: "0x03",
    scanFrom: 0n,
    phase: "burned",
    startTime: 0,
    ...over,
  } as MoveRecord)

const DAI = 10n ** 18n
const funding = (amount: bigint): FundingAmount =>
  ({ amount, credited: amount / 2n, breakdown: { sweepTip: amount / 4n } } as FundingAmount)
const shape = (notes: bigint[], depositTotal = 0n): SpendShape => ({
  notes,
  depositTotal,
  balance: notes.reduce((a, b) => a + b, 0n) + depositTotal,
})

describe("chainFacts", () => {
  it("names a route that is not live, with nothing to fund", () => {
    const facts = chainFacts({
      funding: undefined,
      shape: shape([3n * DAI]),
      cap: 5n * DAI,
    })
    expect(facts).toMatchObject({ routeLive: false, fundingAmount: 0n, chunk: { kind: "fits" } })
    expect(facts.quote).toBeUndefined()
  })

  it("quotes what the add costs and takes, before it starts", () => {
    const facts = chainFacts({
      funding: funding(4n * DAI),
      shape: shape([10n * DAI]),
      cap: 5n * DAI,
    })
    expect(facts.quote).toEqual({ total: 2n * DAI, fixed: DAI, network: DAI })
  })

  it("says the funding comes back in part, and whether one transfer funds a tip on top", () => {
    // Main Account holds one 3 DAI note: one transfer funds up to it, not a unit more.
    const facts = chainFacts({
      funding: funding(2n * DAI),
      shape: shape([3n * DAI]),
      cap: 5n * DAI,
    })
    expect(facts.credited).toBe(DAI)
    expect(facts.fits(3n * DAI)).toBe(true)
    expect(facts.fits(3n * DAI + 1n)).toBe(false)
  })

  it("has no plan over a cap of nothing", () => {
    const facts = chainFacts({
      funding: funding(DAI),
      shape: shape([3n * DAI]),
      cap: 0n,
    })
    expect(facts).toMatchObject({ plan: false, moves: 0 })
  })

  const main = { funding: funding(DAI), shape: shape([3n * DAI]), cap: 2n * DAI }

  it("counts the Savings shares' sends beside Main Account's, each cut to its own cap", () => {
    const facts = chainFacts({ ...main, others: [{ shape: shape([5n * DAI]), cap: 4n * DAI }] })
    // One send of the 2 DAI the funding leaves Main Account, and two of the shares' 5 at 4.
    expect(facts).toMatchObject({ plan: true, moves: 3, balance: 3n * DAI })
  })

  it("counts Savings shares alone when Main Account holds nothing", () => {
    const savings = { shape: shape([DAI]), cap: 4n * DAI }
    const facts = chainFacts({ ...main, shape: shape([]), others: [savings] })
    expect(facts).toMatchObject({ plan: true, moves: 1, balance: 0n })
  })

  it("moves dust shares in one send rather than leaving them behind", () => {
    const facts = chainFacts({ ...main, others: [{ shape: shape([1n]), cap: 4n * DAI }] })
    expect(facts).toMatchObject({ plan: true, moves: 2 })
  })

  it("counts the open paylinks' refunds into Main Account's move, as notes", () => {
    const facts = chainFacts({ ...main, refunds: [DAI, 2n * DAI, 0n] })
    // 2 DAI left after the 1 DAI funding, and 3 DAI refunded, cut at 2 DAI.
    expect(facts).toMatchObject({ plan: true, moves: 3, balance: 3n * DAI })
  })

  it("counts Main Account's sends over what the funding leaves, as signing plans them", () => {
    // Held, 3 DAI takes two sends at a cap of 2 DAI; the 1 DAI funding leaves 2 DAI, one send.
    const signed = planPreauthorizedMoves({
      pay: { token: "0xmain", amount: DAI },
      holdings: [{ token: "0xmain", shape: main.shape, cap: main.cap }],
      links: [],
    })
    expect(signed).toHaveLength(1)
    expect(chainFacts(main).moves).toBe(signed.length)
  })

  it("has no plan when a Savings cap is nothing", () => {
    const facts = chainFacts({ ...main, others: [{ shape: shape([DAI]), cap: 0n }] })
    expect(facts.plan).toBe(false)
  })
})

describe("withdrawalInFlight", () => {
  const sent = (phase: WithdrawalRecord["phase"], over: Partial<WithdrawalRecord> = {}) =>
    ({ localId: "w2", phase, startTime: 0, ...over } as WithdrawalRecord)

  it("counts a withdrawal in any phase but the settled ones", () => {
    expect(withdrawalInFlight([], [sent("done"), sent("failed"), sent("recovered")])).toBe(false)
    expect(withdrawalInFlight([], [sent("done"), sent("finalizing_l1")])).toBe(true)
    expect(withdrawalInFlight([], [])).toBe(false)
  })

  it("leaves the burn a move carries to the move, after the move settled too", () => {
    const claimed = move({ phase: "claimed" })
    expect(withdrawalInFlight([claimed], [sent("finalizing_l1", { localId: "w1" })])).toBe(false)
    const replayed = move({ phase: "claimed", withdrawalLocalId: undefined, replayedFrom: "0xab" })
    const rebuilt = sent("l2_mined", { l2TxHash: "0xAB" as WithdrawalRecord["l2TxHash"] })
    expect(withdrawalInFlight([replayed], [rebuilt])).toBe(false)
    // A withdrawal no move carries still counts, before its burn has a hash too.
    expect(withdrawalInFlight([replayed], [sent("submitting")])).toBe(true)
  })

  it.each([
    ["Sky", { skyMove: { direction: "in" } as WithdrawalRecord["skyMove"] }],
    ["vault", { vaultMove: { holdingId: "fea-vault", nonce: "0x01" as const } }],
  ])("leaves a %s move's burn to the move", (_rail, marker) => {
    expect(withdrawalInFlight([], [sent("l2_mined", marker)])).toBe(false)
  })

  it("counts a legacy group by its latest legs, as its row does", () => {
    const leg = (
      localId: string,
      groupLeg: "gas" | "funds",
      phase: WithdrawalRecord["phase"],
      startTime: number,
    ) => sent(phase, { localId, groupId: "0x0a", groupLeg, startTime })
    const funds = leg("f", "funds", "done", 3)
    // A gas leg sent again replaces its first try, which never finished.
    const replaced = [leg("g1", "gas", "finalizing_l1", 1), leg("g2", "gas", "done", 2), funds]
    expect(withdrawalInFlight([], replaced)).toBe(false)
    expect(withdrawalInFlight([], [leg("g1", "gas", "finalizing_l1", 1), funds])).toBe(true)
  })
})

describe("savingsMoving", () => {
  it("counts a move until it settles", () => {
    expect(savingsMoving([move()], [])).toBe(true)
    expect(savingsMoving([move({ phase: "depositSeen" })], [])).toBe(true)
    expect(savingsMoving([move({ phase: "claimed" })], [])).toBe(false)
    expect(savingsMoving([move({ phase: "recovered" })], [])).toBe(false)
  })

  it("leaves out a move whose burn failed or never went out, and a retired one", () => {
    expect(savingsMoving([move({ phase: "failed" })], [])).toBe(false)
    expect(savingsMoving([move({ phase: "dropped" })], [])).toBe(false)
    expect(savingsMoving([move({ phase: "migrated" })], [])).toBe(false)
  })

  // The burn's hash in another case than the move's copy of it.
  const l2TxHash = "0xAB" as WithdrawalRecord["l2TxHash"]
  const burn = (phase: WithdrawalRecord["phase"]) =>
    ({ localId: "w1", l2TxHash, phase } as WithdrawalRecord)

  it.each([
    ["Sky", { skyMove: { direction: "in" } }],
    ["vault", { vaultMove: { holdingId: "fea-vault", nonce: "0x01" } }],
  ])("counts a %s move's burn until a move carries it", (_rail, marker) => {
    const rebuilt = { ...burn("done"), ...marker } as WithdrawalRecord
    expect(savingsMoving([], [rebuilt])).toBe(true)
    expect(savingsMoving([], [{ ...rebuilt, phase: "failed" }])).toBe(false)
    expect(savingsMoving([move({ phase: "claimed" })], [rebuilt])).toBe(false)
    const replayed = move({ phase: "claimed", withdrawalLocalId: undefined, replayedFrom: "0xab" })
    expect(savingsMoving([replayed], [rebuilt])).toBe(false)
    // A plain withdrawal is no Savings move.
    expect(savingsMoving([], [burn("done")])).toBe(false)
  })
})

describe("savingsState", () => {
  const moves = (records: MoveRecord[], over = {}) => ({
    records,
    loaded: true,
    failed: false,
    ...over,
  })
  const burns = { records: [], hydrated: true }

  it("lets the switch go once every read is in and no move has yet to land", () => {
    expect(savingsState(true, moves([move({ phase: "claimed" })]), burns)).toBe("settled")
    expect(savingsState(true, moves([]), burns)).toBe("settled")
  })

  it("holds the switch while a move has yet to land", () => {
    expect(savingsState(true, moves([move()]), burns)).toBe("moving")
  })

  it.each([
    ["the moves are not replayed", false, moves([]), burns],
    ["the saved moves are unread", true, moves([], { loaded: false }), burns],
    ["the saved moves do not read", true, moves([], { failed: true }), burns],
    ["the withdrawals are unread", true, moves([]), { records: [], hydrated: false }],
  ])("reads as unread while %s", (_, replayed, read, withdrawals) => {
    expect(savingsState(replayed, read, withdrawals)).toBe("unread")
  })
})
