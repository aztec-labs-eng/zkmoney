/**
 * The one row the accounting CSV gives a withdrawal, whatever became of its releases: what it names
 * holds for all of them, and what does not is left out.
 */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import type { MessageOutcome } from "../../../src/engine/withdrawals/withdrawalMessage"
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

/** The whole burn, as a row with no payout to go by sends it. */
const item = withdrawal()
const BURNED = item.kind === "bridge.withdrawal" ? withdrawalAmounts(item.record).grossDisplay : ""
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
  it.each<[string, MessageOutcome | undefined]>([
    ["nobody read", undefined],
    ["only an older build summed", { kind: "unknown", payout: "4" }],
  ])("sends the whole burn with no fee where its release is one %s", (_, outcome) => {
    const { sent, fee } = row([outcome])
    expect(sent?.amount).toBe(BURNED)
    expect(fee).toBeUndefined()
  })

  it("names the address its funds were recovered to, and sends the whole burn", () => {
    const { sent, fee, counterparty, ethereumTxHash } = row([recovered(FIRST)], {
      phase: "recovered",
      recoveryTarget: RECOVERY,
      recoveryTxHash: FIRST_TX,
    })
    expect(sent?.amount).toBe(BURNED)
    expect(fee).toBeUndefined()
    expect(counterparty?.address).toBe(RECOVERY)
    expect(ethereumTxHash).toBe(FIRST_TX)
  })
})
