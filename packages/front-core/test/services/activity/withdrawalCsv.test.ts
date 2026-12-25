/**
 * The one row the accounting CSV gives a withdrawal, whatever became of its releases: what it names
 * holds for all of them, and what does not is left out.
 */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import type { ActivityItem } from "../../../src/engine/feed/feedRules"
import type { MessageOutcome } from "../../../src/engine/withdrawals/withdrawalMessage"
import { liftWithdrawal } from "../../../src/storageMigrations/withdrawalMessages"
import { withdrawalAmounts } from "../../../src/core/services/bridge/withdrawalAmounts"
import { only, paid, withdrawal, RECIPIENT } from "./csvFixtures"

const RECOVERY = "0x00000000000000000000000000000000000000e5"
const [FIRST_TX, SECOND_TX] = ["0xl1a", "0xl1b"]
const [FIRST, SECOND] = [paid("5.5", 18, FIRST_TX), paid("4", 18, SECOND_TX)]
const recovered = (outcome: typeof FIRST): MessageOutcome => ({
  ...outcome,
  kind: "recovered",
  beneficiary: RECOVERY,
})
const row = (outcomes: (MessageOutcome | undefined)[], extra = {}) =>
  only({ items: [withdrawal(extra, outcomes)] })!

const { record: STORED } = withdrawal() as Extract<ActivityItem, { kind: "bridge.withdrawal" }>
/** The whole burn, as a row with no payout to go by sends it. */
const BURNED = withdrawalAmounts(STORED).grossDisplay
const paidIn = (...outcomes: (typeof FIRST)[]) =>
  outcomes.reduce((sum, { payout }) => sum + BigInt(payout), 0n)

describe("a withdrawal of several releases", () => {
  it("sends what they all paid, with the rest of the burn as the fee", () => {
    const { sent, fee, counterparty } = row([FIRST, SECOND])
    expect(sent?.amount).toBe(formatUnits(paidIn(FIRST, SECOND), 18))
    expect(Number(sent?.amount) + Number(fee?.amount)).toBe(Number(BURNED))
    expect(counterparty?.address).toBe(RECIPIENT)
  })

  it.each<[string, MessageOutcome | undefined]>([
    ["has a release nobody read", undefined],
    ["has only the sum an older build made of a release", { kind: "unknown", payout: "4" }],
    ["had a release recovered", recovered(SECOND)],
  ])("sends the whole burn with no fee where it %s", (_, second) => {
    const { sent, fee } = row([FIRST, second])
    expect(sent?.amount).toBe(BURNED)
    expect(fee).toBeUndefined()
  })

  it.each([
    ["one", [FIRST, recovered(SECOND)], "done"],
    ["every one", [recovered(FIRST), recovered(SECOND)], "recovered"],
  ])("names nobody where %s was recovered to another address", (_, outcomes, phase) => {
    expect(row(outcomes, { phase }).counterparty).toBeUndefined()
  })

  it("names the L1 tx only where one made every release", () => {
    expect(row([FIRST, SECOND]).ethereumTxHash).toBeUndefined()
    expect(row([FIRST, undefined]).ethereumTxHash).toBeUndefined()
    expect(row([FIRST, { ...SECOND, l1TxHash: FIRST.l1TxHash }]).ethereumTxHash).toBe(FIRST_TX)
  })
})

describe("a withdrawal of one release", () => {
  it("sends the payout an older build stored, with the rest of the burn as the fee", () => {
    const { messages: _, ...burn } = STORED
    const record = liftWithdrawal({ ...burn, receivedAmount: FIRST.payout, l1TxHash: "0x4e" })
    const { sent, fee } = only({ items: [{ kind: "bridge.withdrawal", record }] })!
    expect(sent?.amount).toBe(formatUnits(paidIn(FIRST), 18))
    expect(Number(sent?.amount) + Number(fee?.amount)).toBe(Number(BURNED))
  })

  it("sends the whole burn with no fee where its record stores no payout", () => {
    const { sent, fee } = row([undefined])
    expect(sent?.amount).toBe(BURNED)
    expect(fee).toBeUndefined()
  })

  it("names the address its funds were recovered to, and what arrived there", () => {
    const { sent, counterparty, ethereumTxHash } = row([recovered(FIRST)], {
      phase: "recovered",
      recoveryTarget: RECOVERY,
      recoveryTxHash: FIRST_TX,
    })
    expect(sent?.amount).toBe(formatUnits(paidIn(FIRST), 18))
    expect(counterparty?.address).toBe(RECOVERY)
    expect(ethereumTxHash).toBe(FIRST_TX)
  })
})
