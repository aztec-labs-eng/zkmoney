// @vitest-environment node
/** How a debit goes out as the messages of one transaction, and what lands after their fees. */
import { describe, expect, it } from "vitest"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  debitForReceived,
  messageAmounts,
  messagePlans,
  type MessagePlan,
  type MessageTerms,
} from "../../src/limits/withdrawalMessages"
import { CENT, limitsIn, NETWORK_MAX, PUBLISHED_LIMIT } from "../fixtures/limits"

const IN_SIX = limitsIn(6)
/** How many messages a transaction carries here, a test input. */
const CAPACITY = 4
const FULL = BigInt(CAPACITY)

const sum = (amounts: readonly bigint[]) => amounts.reduce((a, b) => a + b, 0n)
const largest = (amounts: readonly bigint[]) => amounts.reduce((a, b) => (b > a ? b : a))

describe("messageAmounts", () => {
  describe.each([
    ["the network's maximum", NETWORK_MAX],
    ["the network's maximum in six decimals", IN_SIX.networkMax],
    ["a maximum under the published limit", PUBLISHED_LIMIT / 2n],
    ["a maximum with dust under a cent", NETWORK_MAX - 1n],
  ])("within %s", (_, max) => {
    it.each([
      ["one unit", 1n],
      ["one unit under the maximum", max - 1n],
      ["the maximum", max],
      ["one unit over the maximum", max + 1n],
      ["one unit under three maximums", max * 3n - 1n],
      ["two units under three maximums", max * 3n - 2n],
      ["one unit over three maximums", max * 3n + 1n],
      ["equal messages under the maximum", (max - 1n) * FULL],
      ["all a transaction carries", max * FULL],
    ])("carries %s in the fewest near-equal messages, larger first", (_, debit) => {
      const amounts = messageAmounts(debit, max, CAPACITY)!
      expect(sum(amounts)).toBe(debit)
      expect(largest(amounts)).toBeLessThanOrEqual(max)
      // One message fewer could not hold it.
      expect(BigInt(amounts.length - 1) * max).toBeLessThan(debit)
      expect(amounts.every((amount, i) => i === 0 || amount <= amounts[i - 1]!)).toBe(true)
      expect(amounts[0]! - amounts.at(-1)!).toBeLessThanOrEqual(1n)
    })

    it("has none for one unit more than a transaction carries", () => {
      expect(messageAmounts(max * FULL + 1n, max, CAPACITY)).toBeUndefined()
      expect(messageAmounts(max * FULL + 1n, max, CAPACITY + 1)).toHaveLength(CAPACITY + 1)
    })
  })

  it.each([
    ["no debit", 0n, NETWORK_MAX],
    ["a negative debit", -1n, NETWORK_MAX],
    ["a message that can hold nothing", NETWORK_MAX, 0n],
    ["no cap read", NETWORK_MAX, undefined],
  ])("has none for %s", (_, debit, max) => {
    expect(messageAmounts(debit, max, CAPACITY)).toBeUndefined()
  })
})

/** The executor's fee and the prover tip, test inputs, each unlike the other fees. */
const EXECUTOR_FEE = CENT * 7n
const PROVER_TIP = CENT * 125n
/** What L1 takes from each message. */
const PER_MESSAGE = EXECUTOR_FEE + WITHDRAW_RELAYER_TIP

const within = (txAmountCap: bigint | undefined): MessageTerms => ({
  txAmountCap,
  capacity: CAPACITY,
  withdrawalFee: EXECUTOR_FEE,
  withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
})
const TERMS = within(NETWORK_MAX)

/** Holds a plan for `debit` to what every plan promises; its tip is zero at Standard. */
function expectSound(
  plan: MessagePlan | undefined,
  want: { debit: bigint; count: bigint; tip: bigint; max?: bigint },
) {
  const { debit, count, tip, max = NETWORK_MAX } = want
  const { messages, feeAtomic } = plan!
  const amounts = messages.map((m) => m.amountAtomic)
  expect(amounts).toHaveLength(Number(count))
  expect(sum(amounts)).toBe(debit)
  for (const { amountAtomic, proverTipAtomic } of messages) {
    expect(amountAtomic).toBeLessThanOrEqual(max)
    expect(amountAtomic).toBeGreaterThan(PER_MESSAGE + proverTipAtomic)
  }
  expect(feeAtomic).toBe(count * PER_MESSAGE + tip)
  // One message holds the whole tip: the first of the largest.
  const holder = amounts.indexOf(largest(amounts))
  messages.forEach((m, i) => expect(m.proverTipAtomic).toBe(i === holder ? tip : 0n))
}

describe("messagePlans", () => {
  it.each([
    ["one message", NETWORK_MAX, 1n],
    ["two equal messages", NETWORK_MAX * 2n, 2n],
    ["three messages with a unit left over", NETWORK_MAX * 3n - 2n, 3n],
    ["three messages with two units left over", NETWORK_MAX * 3n - 1n, 3n],
    ["as many messages as a transaction carries", NETWORK_MAX * FULL, FULL],
  ])("plans %s at each speed, with the tip paid once", (_, debit, count) => {
    const plans = messagePlans(debit, TERMS, PROVER_TIP)!
    expectSound(plans.standard, { debit, count, tip: 0n })
    expectSound(plans.faster, { debit, count, tip: PROVER_TIP })
  })

  it("offers Standard only when no tip is offered", () => {
    const plans = messagePlans(NETWORK_MAX, TERMS, undefined)!
    expectSound(plans.standard, { debit: NETWORK_MAX, count: 1n, tip: 0n })
    expect(plans.faster).toBeUndefined()
  })

  it("has no plan at either speed for more than a transaction carries, or with no cap read", () => {
    expect(messagePlans(NETWORK_MAX * FULL + 1n, TERMS, PROVER_TIP)).toBeUndefined()
    expect(messagePlans(NETWORK_MAX, within(undefined), PROVER_TIP)).toBeUndefined()
  })

  /** The most a message can debit and still land nothing once it pays the tip as well. */
  const TIP_FLOOR = PER_MESSAGE + PROVER_TIP

  it.each([
    ["one message", 1n],
    ["every message of several", FULL],
  ])("offers Standard only when the tip would leave %s nothing to land", (_, count) => {
    const debit = TIP_FLOOR * count
    const plans = messagePlans(debit, within(TIP_FLOOR), PROVER_TIP)!
    expectSound(plans.standard, { debit, count, tip: 0n, max: TIP_FLOOR })
    expect(plans.faster).toBeUndefined()
  })

  it("places the tip when only the first message can hold it", () => {
    // Two messages: one with a unit to spare for the tip, the other without.
    const debit = TIP_FLOOR * 2n + 1n
    const max = TIP_FLOOR + 1n
    const plans = messagePlans(debit, within(max), PROVER_TIP)!
    expectSound(plans.faster, { debit, count: 2n, tip: PROVER_TIP, max })
  })

  it("has no plan when a message would land nothing at Standard", () => {
    // Two messages: one lands a unit, the other nothing.
    const low = within(PER_MESSAGE + 1n)
    expect(messagePlans(PER_MESSAGE * 2n + 1n, low, PROVER_TIP)).toBeUndefined()
    expect(messagePlans(PER_MESSAGE * 2n + 2n, low, PROVER_TIP)?.standard).toBeDefined()
  })
})

describe("debitForReceived", () => {
  /** What one message pays, a test input. */
  const FEE = CENT * 125n

  describe.each([
    ["a small fee", NETWORK_MAX, FEE],
    ["a small fee in six decimals", IN_SIX.networkMax, IN_SIX.cent * 125n],
    ["a fee of half the maximum", NETWORK_MAX, NETWORK_MAX / 2n],
    ["a fee one unit under the maximum", NETWORK_MAX, NETWORK_MAX - 1n],
  ])("with %s", (_, max, fee) => {
    /** The most one message lands. */
    const lands = max - fee

    it.each([
      ["one unit", 1n],
      ["the most one message lands", lands],
      ["one unit more than one message lands", lands + 1n],
      ["one unit less than two messages land", lands * 2n - 1n],
      ["the most a transaction's messages land", lands * FULL],
    ])("lands exactly %s, in as many messages as it pays fees for", (_, received) => {
      const debit = debitForReceived(received, max, fee)!
      const count = (debit - received) / fee
      expect(debit - count * fee).toBe(received)
      // The messages it pays for can land it, and one fewer could not.
      expect(received).toBeLessThanOrEqual(count * lands)
      expect((count - 1n) * lands).toBeLessThan(received)
      expect(messageAmounts(debit, max, CAPACITY)).toHaveLength(Number(count))
    })
  })

  it("has no debit where the fee takes a whole message", () => {
    expect(debitForReceived(1n, FEE, FEE)).toBeUndefined()
    expect(debitForReceived(1n, FEE - 1n, FEE)).toBeUndefined()
  })
})
