/**
 * A payment intent: one invoice row, the commitment that names it, and the state it has reached.
 *
 * The states are about custody of the payer's money, not about the tenant's ledger — an invoice row
 * is unpaid/paid/ignored, an intent is intended/escrowed/funded/claimed/refunded/failed. `escrowed`
 * funds exist and are the payee's to take; on the bank route that is the L2 burn whose L2->L1 message
 * names the provider's deposit address, and `funded` is that message released on L1, so the address
 * holds the money. `claimed` means the payee took them; `refunded` means they came back. Nothing
 * leaves a terminal state.
 */

import type { PaymentCommitment } from "./commitment.js"
import { assertDecimals, type TokenRef } from "./token.js"
import { assertCurrency, assertExactDecimal } from "../store/exactDecimal.js"

/** The stored invoice row a payment settles. */
export interface InvoiceKey {
  tenantId: string
  gmailMessageId: string
}

export const PAYMENT_INTENT_STATES = [
  "intended",
  "escrowed",
  "funded",
  "claimed",
  "refunded",
  "failed",
] as const

export type PaymentState = (typeof PAYMENT_INTENT_STATES)[number]

const TRANSITIONS: Record<PaymentState, readonly PaymentState[]> = {
  intended: ["escrowed", "failed"],
  escrowed: ["funded", "claimed", "refunded", "failed"],
  funded: ["claimed", "refunded", "failed"],
  claimed: [],
  refunded: [],
  failed: [],
}

export function isTerminal(state: PaymentState): boolean {
  return TRANSITIONS[state].length === 0
}

export function canTransition(from: PaymentState, to: PaymentState): boolean {
  return TRANSITIONS[from].includes(to)
}

export class PaymentTransitionError extends Error {
  constructor(readonly from: PaymentState, readonly to: PaymentState) {
    super(`payment cannot go ${from} -> ${to}`)
    this.name = "PaymentTransitionError"
  }
}

export function transition(from: PaymentState, to: PaymentState): PaymentState {
  if (!canTransition(from, to)) throw new PaymentTransitionError(from, to)
  return to
}

export interface PaymentIntent {
  id: string
  invoice: InvoiceKey
  /** Carries its own salt and preimage, so an intent has exactly one copy of each. */
  commitment: PaymentCommitment
  /** What the payer funds the escrow with. */
  fundingToken: TokenRef
  /** What the payee receives, and the denomination the exact output is measured in. */
  settlementToken: TokenRef
  /** The invoiced total, exact decimal, in `settlementToken`. */
  amount: string
  /** ISO 4217, as the invoice printed it. */
  currency: string
  /**
   * Headroom over the quoted input, in basis points. An exact-output swap must be allowed to spend
   * more than the quote or a tick of price movement fails the payment; whatever it does not spend
   * refunds. Zero would make every settlement a race against the quote.
   */
  bufferBps: number
  state: PaymentState
  createdAt: Date
  updatedAt: Date
}

/** 50% caps a fat-finger; a real buffer is tens of bps. */
const MAX_BUFFER_BPS = 5_000

export function assertBufferBps(bufferBps: number): number {
  if (!Number.isInteger(bufferBps) || bufferBps < 1 || bufferBps > MAX_BUFFER_BPS) {
    throw new RangeError(`bufferBps must be an integer 1-${MAX_BUFFER_BPS} (got ${bufferBps})`)
  }
  return bufferBps
}

export interface PaymentIntentInput {
  id?: string
  invoice: InvoiceKey
  commitment: PaymentCommitment
  fundingToken: TokenRef
  settlementToken: TokenRef
  amount: string
  currency: string
  bufferBps: number
  now?: Date
}

/**
 * Starts an intent at `intended`. The amount is the invoiced total whether or not a proof binds it;
 * what a proof binds is `commitment.preimage.amount.evidence`, and this never overwrites it.
 */
export function createPaymentIntent(input: PaymentIntentInput): PaymentIntent {
  const now = input.now ?? new Date()
  assertDecimals(input.fundingToken.decimals, "funding token")
  assertDecimals(input.settlementToken.decimals, "settlement token")
  return {
    id: input.id ?? crypto.randomUUID(),
    invoice: input.invoice,
    commitment: input.commitment,
    fundingToken: input.fundingToken,
    settlementToken: input.settlementToken,
    amount: assertExactDecimal(input.amount, "invoiced amount"),
    currency: assertCurrency(input.currency, "invoiced currency"),
    bufferBps: assertBufferBps(input.bufferBps),
    state: "intended",
    createdAt: now,
    updatedAt: now,
  }
}

export function advance(intent: PaymentIntent, to: PaymentState, now = new Date()): PaymentIntent {
  return { ...intent, state: transition(intent.state, to), updatedAt: now }
}
