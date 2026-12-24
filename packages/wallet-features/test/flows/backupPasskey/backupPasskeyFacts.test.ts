// @vitest-environment node
import type { MoveRecord, WithdrawalRecord } from "@obsidion/front-core/headless"
import type { FundingAmount, SpendShape } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  chainFacts,
  savingsMoving,
  savingsState,
  withdrawalInFlight,
} from "../../../src/flows/backupPasskey/backupPasskeyFacts"

/** A Savings move in, burned and waiting for its deposit. */
const move = (over: Partial<MoveRecord> = {}): MoveRecord =>
  ({
    id: "m1",
    holdingId: "fea-sky",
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
      charge: 0n,
    })
    expect(facts).toMatchObject({ routeLive: false, fundingAmount: 0n, chunk: { kind: "fits" } })
    expect(facts.quote).toBeUndefined()
  })

  it("quotes what the add costs and takes, before it starts", () => {
    const facts = chainFacts({
      funding: funding(4n * DAI),
      shape: shape([10n * DAI]),
      cap: 5n * DAI,
      charge: 0n,
    })
    expect(facts.quote).toEqual({ total: 2n * DAI, fixed: DAI, network: DAI })
  })

  it("says the funding comes back in part, and whether one transfer funds a tip on top", () => {
    // Main Account holds one 3 DAI note: one transfer funds up to it, not a unit more.
    const facts = chainFacts({
      funding: funding(2n * DAI),
      shape: shape([3n * DAI]),
      cap: 5n * DAI,
      charge: 0n,
    })
    expect(facts.credited).toBe(DAI)
    expect(facts.fits(3n * DAI)).toBe(true)
    expect(facts.fits(3n * DAI + 1n)).toBe(false)
  })

  const main = { funding: funding(DAI), shape: shape([3n * DAI]), cap: 2n * DAI, charge: 0n }

  it("has a plan over Main Account and the Savings shares", () => {
    const facts = chainFacts({ ...main, others: [{ shape: shape([5n * DAI]), cap: 4n * DAI }] })
    expect(facts.plan).toBe(true)
  })

  it.each([
    ["Main Account's", { cap: 0n }],
    ["a Savings", { others: [{ shape: shape([DAI]), cap: 0n }] }],
  ])("has no plan when %s cap is nothing", (_, over) => {
    expect(chainFacts({ ...main, ...over }).plan).toBe(false)
  })
})

describe("withdrawalInFlight", () => {
  it("counts a withdrawal in any phase but the settled ones", () => {
    expect(
      withdrawalInFlight([{ phase: "done" }, { phase: "failed" }, { phase: "recovered" }]),
    ).toBe(false)
    expect(withdrawalInFlight([{ phase: "done" }, { phase: "finalizing_l1" }])).toBe(true)
    expect(withdrawalInFlight([])).toBe(false)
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

  it("counts a move's burn until a move carries it", () => {
    const rebuilt: WithdrawalRecord = { ...burn("done"), vaultMove: { nonce: "0x01" } }
    expect(savingsMoving([], [rebuilt])).toBe(true)
    expect(savingsMoving([], [{ ...rebuilt, phase: "failed" }])).toBe(false)
    expect(savingsMoving([move({ phase: "claimed" })], [rebuilt])).toBe(false)
    const replayed = move({ phase: "claimed", withdrawalLocalId: undefined, replayedFrom: "0xab" })
    expect(savingsMoving([replayed], [rebuilt])).toBe(false)
    // No replay reads the burn of an older build's Sky escrow.
    expect(savingsMoving([], [{ ...rebuilt, toEscrow: true }])).toBe(false)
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
