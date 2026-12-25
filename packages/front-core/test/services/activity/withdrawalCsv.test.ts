/**
 * The one row the accounting CSV gives a withdrawal, whatever became of its releases: what it names
 * holds for all of them, and what does not is left out.
 */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import type { ActivityItem } from "../../../src/engine/feed/feedRules"
import type { MessageOutcome } from "../../../src/engine/withdrawals/withdrawalMessage"
import { burnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import { withdrawalTransition } from "../../../src/engine/withdrawals/withdrawalTransition"
import { liftWithdrawal } from "../../../src/storageMigrations/withdrawalMessages"
import { withdrawalAmounts } from "../../../src/core/services/bridge/withdrawalAmounts"
import { only, paid, withdrawal, RECIPIENT, T0 } from "./csvFixtures"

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

type Withdrawal = Extract<ActivityItem, { kind: "bridge.withdrawal" }>
const { record: STORED } = withdrawal() as Withdrawal
/** The whole burn, as a row with no payout to go by sends it. */
const { grossAtomic: BURNED, grossDisplay: BURNED_DISPLAY } = withdrawalAmounts(STORED)
const dai = (atomic: bigint) => formatUnits(atomic, STORED.tokenDecimals)
/** The figures of a row that sends what `outcomes` paid, with the rest of the burn as the fee. */
const paying = (...outcomes: (typeof FIRST)[]) => {
  const payout = outcomes.reduce((sum, outcome) => sum + BigInt(outcome.payout), 0n)
  return { sent: { amount: dai(payout) }, fee: { amount: dai(BURNED - payout) } }
}

it.each<[string, (MessageOutcome | undefined)[]]>([
  ["one release", [undefined]],
  ["several, one of them unread,", [FIRST, undefined]],
])("sends the whole burn with no fee where a withdrawal of %s has no payout to go by", (_, all) => {
  const { sent, fee } = row(all)
  expect(sent?.amount).toBe(BURNED_DISPLAY)
  expect(fee).toBeUndefined()
})

describe("a withdrawal of several releases", () => {
  it("sends what they all paid, with the rest of the burn as the fee", () => {
    const sent = row([FIRST, SECOND])
    expect(sent).toMatchObject(paying(FIRST, SECOND))
    expect(sent.counterparty?.address).toBe(RECIPIENT)
  })

  it.each([
    ["one", [FIRST, recovered(SECOND)], "done"],
    ["every one", [recovered(FIRST), recovered(SECOND)], "recovered"],
  ])("names nobody, nor what arrived, where %s was recovered elsewhere", (_, outcomes, phase) => {
    const sent = row(outcomes, { phase })
    expect(sent.counterparty).toBeUndefined()
    expect(sent.sent?.amount).toBe(BURNED_DISPLAY)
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
    expect(only({ items: [{ kind: "bridge.withdrawal", record }] })).toMatchObject(paying(FIRST))
  })

  it("names the address of a recovery read after it ended, and sends what that paid", () => {
    const { record: ended } = withdrawal({}, [{ kind: "unknown" }]) as Withdrawal
    const found = { withdrawalId: undefined, outcome: recovered(FIRST), ...burnSeen(ended) }
    const record = withdrawalTransition(ended, { type: "messageOutcome", ...found }, T0)!
    const sent = only({ items: [{ kind: "bridge.withdrawal", record }] })
    expect(sent).toMatchObject({ ...paying(FIRST), ethereumTxHash: FIRST_TX })
    expect(sent?.counterparty?.address).toBe(RECOVERY)
  })

  it("names the address of a recovery an older build stored, and sends its sum", () => {
    const recovery = { recoveryTarget: RECOVERY, recoveryTxHash: FIRST_TX }
    const summed: MessageOutcome = { kind: "unknown", payout: FIRST.payout }
    const sent = row([summed], { phase: "recovered", ...recovery })
    expect(sent).toMatchObject({ ...paying(FIRST), ethereumTxHash: FIRST_TX })
    expect(sent.counterparty?.address).toBe(RECOVERY)
  })
})
