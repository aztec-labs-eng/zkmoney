/**
 * Settlement is an exact-OUTPUT swap.
 *
 * An exact-input swap fixes what the payee receives the currency of, not the amount of, and an
 * invoice for 287.85 settled at 281.10 is an unpaid invoice with a balance. So the output is the
 * invoiced total to the base unit, the input is capped, and whatever the route does not spend goes
 * back to the payer — never to the route, never to the payee.
 */

import type { PaymentIntent } from "./intent.js"
import { assertBaseUnits, toBaseUnits, type TokenRef } from "./token.js"

export interface SettlementQuote {
  intentId: string
  inputToken: TokenRef
  outputToken: TokenRef
  /** Base units. The most of `inputToken` the escrow may spend; above it the swap must revert. */
  maxInput: string
  /** Base units. What the payee receives, to the unit. Not a minimum, not a range. */
  exactOutput: string
  /** The invoiced total `exactOutput` encodes, for the human reading the confirmation. */
  invoiced: { value: string; currency: string }
  /** Unix seconds. Past it the escrow refunds rather than settling at a stale price. */
  deadline: number
  /** Where the unspent input lands. The payer. */
  refundTo: string
  /** Unix seconds the route was priced at. */
  quotedAt: number
  /** Base units of `inputToken` the route priced. `maxInput` is this plus the intent's buffer. */
  quotedInput: string
}

export function assertUnixSeconds(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be whole unix seconds (got ${value})`)
  }
  return value
}

/** Rounds up: a cap short by one unit is a payment that fails at the last tick. */
export function maxInputFor(quotedInput: string, bufferBps: number): string {
  assertBaseUnits(quotedInput, "quoted input")
  const scaled = BigInt(quotedInput) * BigInt(10_000 + bufferBps)
  return ((scaled + 9_999n) / 10_000n).toString()
}

export interface SettlementQuoteInput {
  intent: PaymentIntent
  /** What the route says the exact output costs right now, in funding-token base units. */
  quotedInput: string
  refundTo: string
  quotedAt: number
  deadline: number
}

export function buildSettlementQuote(input: SettlementQuoteInput): SettlementQuote {
  const { intent } = input
  const quotedAt = assertUnixSeconds(input.quotedAt, "quotedAt")
  const deadline = assertUnixSeconds(input.deadline, "deadline")
  if (deadline <= quotedAt) throw new RangeError(`deadline ${deadline} is not after ${quotedAt}`)
  if (!input.refundTo)
    throw new TypeError("refundTo is required: unspent input has to go somewhere")

  return {
    intentId: intent.id,
    inputToken: intent.fundingToken,
    outputToken: intent.settlementToken,
    maxInput: maxInputFor(input.quotedInput, intent.bufferBps),
    exactOutput: toBaseUnits(intent.amount, intent.settlementToken.decimals),
    invoiced: { value: intent.amount, currency: intent.currency },
    deadline,
    refundTo: input.refundTo,
    quotedAt,
    quotedInput: assertBaseUnits(input.quotedInput, "quoted input"),
  }
}

export function isExpired(quote: SettlementQuote, nowSeconds: number): boolean {
  return nowSeconds >= quote.deadline
}

/** What settled has to be what was invoiced. The one check between a quote and a payment. */
export function settlesInvoice(quote: SettlementQuote, intent: PaymentIntent): boolean {
  return (
    quote.intentId === intent.id &&
    quote.exactOutput === toBaseUnits(intent.amount, intent.settlementToken.decimals) &&
    quote.invoiced.value === intent.amount &&
    quote.invoiced.currency === intent.currency
  )
}
