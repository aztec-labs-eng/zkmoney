/**
 * The escrow that holds a payee's money until they claim it.
 *
 * It is the shipped email-locked paylink's vocabulary. `PaylinkEmail.deposit` funds a counterfactual,
 * initializerless contract whose address derives from its key material alone, and the note it writes
 * binds a locked hash, a key registry the claim is checked against, and the vkey the claim proof
 * must verify under. No new on-chain machinery: this file builds that one call from an intent and
 * hands it to a chain. With an invoice witness the chain funds `PaylinkInvoice` instead, through
 * the invoice's own proof (`invoiceDeposit.ts`).
 *
 * The note names a proof TIER rather than a circuit, so the vkey is not a deposit argument: a
 * claimer supplies the key their proof was made against and `PaylinkProofTierRegistry` reverts the
 * transaction unless the tier admits it. The locked hash is the commitment's own payee field, and
 * claiming is a DKIM-signed reply from that domain — see `claim.ts`.
 *
 * The balance the escrow holds is the exact OUTPUT of the settlement swap — the invoiced total to
 * the base unit, in the settlement token. The funding token never reaches the escrow; the unspent
 * input refunds to the payer at the swap.
 *
 * Nothing here is skipped when no chain is configured. The call is built in full, then thrown,
 * carried on the error, so a caller reads exactly what would have been sent.
 */

import { requireAlignedInvoice, type AlignedInvoice } from "./aligned.js"
import { buildClaimLink, replyToAddress, type ClaimLink } from "./claim.js"
import { buildCommitment, verifyCommitment, type AmountEvidence } from "./commitment.js"
import type { FieldHex } from "./fields.js"
import { advance, transition, type PaymentIntent } from "./intent.js"
import { settlesInvoice, type SettlementQuote } from "./settlement.js"
import type { InvoiceWitness } from "./invoiceDeposit.js"
import { assertBaseUnits, toBaseUnits } from "./token.js"

/** The escrow flavor. Same string the wallet's contract map keys `paylinkEmail` under. */
export const ESCROW_CONTRACT = "paylinkEmail"

/**
 * `PaylinkEmail.deposit` reads its arguments positionally, so this order is the call. Kept beside
 * the shape it names — a field renamed here without moving its slot is still the same call.
 */
export const ESCROW_DEPOSIT_ARGS = [
  "amount",
  "proofRegistry",
  "oidcKeyRegistry",
  "emailHash",
  "fromClaimable",
  "untilClaimable",
  "tokenAddress",
  "sender",
] as const

/** The identity binding the escrow note carries. Read from the served profile, never guessed here. */
export interface EscrowBinding {
  /**
   * `PaylinkProofTierRegistry`: which vkey each tier admits at each role, and token scales. Absent
   * when the manifest publishes no registry: an invoice escrow commits to what it admits in its own
   * terms, so only the email route below needs one.
   */
  proofRegistry?: string
  /** The key archive the identity proof resolves a signing key against. */
  oidcKeyRegistry: string
}

/** A fully built `PaylinkEmail.deposit`. Every field is a deposit argument except the last two. */
export interface EscrowDeposit {
  contract: typeof ESCROW_CONTRACT
  /** Whole base units of `tokenAddress`. The exact output of the settlement swap. */
  amount: string
  proofRegistry: string
  oidcKeyRegistry: string
  /** The commitment's payee field. What the claim proof must reproduce from a signed reply. */
  emailHash: FieldHex
  /** Unix seconds, measured on the L2 clock. 0 opens the claim immediately. */
  fromClaimable: number
  untilClaimable: number
  /** The settlement token. The escrow holds this, not the funding token. */
  tokenAddress: string
  /** The funding account. Refund rights bind to `poseidon2([sender])` in the note. */
  sender: string
  /** Ties the escrow to the invoice. PaylinkNote has no slot for it, so it rides the claim link. */
  commitment: FieldHex
  /** What stands behind the figure being escrowed. Set from the commitment, never invented. */
  evidence: AmountEvidence
}

/**
 * The positional vector, in `ESCROW_DEPOSIT_ARGS` order. The depositor widens `amount` to u128 and
 * the timestamps to u64.
 */
export function escrowDepositArgs(deposit: EscrowDeposit): readonly (string | number)[] {
  return [
    deposit.amount,
    deposit.proofRegistry,
    deposit.oidcKeyRegistry,
    deposit.emailHash,
    deposit.fromClaimable,
    deposit.untilClaimable,
    deposit.tokenAddress,
    deposit.sender,
  ]
}

/** What the depositor returns once the deposit is submitted. */
export interface EscrowDepositResult {
  /** The counterfactual escrow, derived from the paylink key material at salt 0. */
  escrowAddress: string
  /** Completes the escrow address for a claimer who holds only the link. */
  partialAddress: string
  /** The link secret. Reaches the payee only over the address the invoice was sent from. */
  secret: FieldHex
  txHash: string
  /** What `PaylinkService.generatePaymentLink` returned. Carried verbatim, never rebuilt here. */
  paylinkUrl: string
  /** The block the deposit landed in. */
  block?: number
  /** From the call to the transaction leaving: simulation, the client proof and the send. */
  sendMs?: number
}

/**
 * A chain to send the deposit to. Absent means no chain is configured, which is a loud failure, not
 * a no-op.
 */
export interface EscrowChain {
  /** L2 head, unix seconds. The claim window is checked against L2 time, so wall clock cannot set it. */
  headTimestamp(): Promise<number>
  /**
   * Runs `PaylinkEmail.deposit` with exactly these arguments, or `deposit_with_invoice` over them
   * and the invoice's witness.
   */
  deposit(deposit: EscrowDeposit, invoice?: InvoiceWitness): Promise<EscrowDepositResult>
}

/**
 * Absolute L2 seconds, or a span opening at the L2 head. A span claims immediately, which is what an
 * invoice payment wants — and it leaves the grace refund (`now < from_claimable`) unreachable.
 */
export type EscrowWindow = { fromClaimable: number; untilClaimable: number } | { seconds: number }

export interface EscrowRequest {
  intent: PaymentIntent
  /** The invoice the intent names. The escrow locks to its From address, not just its domain. */
  invoice: AlignedInvoice
  binding: EscrowBinding
  /** The L2 account funding the escrow, and where unspent swap input refunds to. */
  payer: string
  /** Origin this service serves the claim page from. */
  claimOrigin: string
  /** Origin the wallet serves paylinks from. The escrow's own link is pinned to it. */
  walletOrigin: string
  window: EscrowWindow
  /** The swap that produced the escrowed balance. Checked against the intent when present. */
  quote?: SettlementQuote
  chain?: EscrowChain
  /** The invoice's proof, rebuilt. Present, the escrow is funded only if the proof holds. */
  invoiceWitness?: InvoiceWitness
}

export interface Escrow {
  /** The intent at `escrowed`. */
  intent: PaymentIntent
  deposit: EscrowDeposit
  link: ClaimLink
  txHash: string
  block?: number
  sendMs?: number
}

/** The intent, the invoice and the quote disagree about what is being paid. */
export class EscrowMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "EscrowMismatchError"
  }
}

/** The deposit is in and the link is not. The escrow named here holds real funds. */
export class EscrowLinkError extends Error {
  constructor(
    readonly deposit: EscrowDeposit,
    readonly result: EscrowDepositResult,
    cause: unknown,
  ) {
    super(
      `escrow ${result.escrowAddress} is funded (${result.txHash}) but its claim link could not ` +
        "be built",
      { cause },
    )
    this.name = "EscrowLinkError"
  }
}

/** No node to send to. Carries the built call so a caller can read what was about to happen. */
export class EscrowChainUnavailableError extends Error {
  constructor(reason: string, readonly deposit: EscrowDeposit | null) {
    super(`no chain configured: ${reason}`)
    this.name = "EscrowChainUnavailableError"
  }
}

/** The email route needs a published proof registry and the manifest states none. */
export class EscrowBindingUnavailableError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = "EscrowBindingUnavailableError"
  }
}

function assertSeconds(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be whole non-negative unix seconds (got ${value})`)
  }
  return value
}

/**
 * The commitment must verify, must name a figure, and must be this invoice's. An escrow funded
 * against a commitment that reopens to something else pays a stranger.
 */
function payableAmount(request: EscrowRequest) {
  const { intent, invoice } = request
  requireAlignedInvoice(invoice)

  if (!verifyCommitment(intent.commitment)) {
    throw new EscrowMismatchError(`intent ${intent.id} carries a commitment that does not verify`)
  }

  const amount = intent.commitment.preimage.amount
  if (amount.evidence === "none") {
    throw new EscrowMismatchError(
      `intent ${intent.id} commits to no figure, so nothing ties its escrow to the invoiced total`,
    )
  }
  if (amount.value !== intent.amount || amount.currency !== intent.currency) {
    throw new EscrowMismatchError(
      `intent ${intent.id} escrows ${intent.amount} ${intent.currency} against a commitment to ` +
        `${amount.value} ${amount.currency}`,
    )
  }

  const rebuilt = buildCommitment(invoice, amount, intent.commitment.salt)
  if (rebuilt.commitment !== intent.commitment.commitment) {
    throw new EscrowMismatchError(
      `commitment ${intent.commitment.commitment} does not reopen to invoice ${invoice.gmailMessageId}`,
    )
  }

  return amount
}

/** The invoiced total in settlement-token base units, cross-checked against the quote. */
function exactOutput(request: EscrowRequest): string {
  const { intent, quote } = request
  const output = toBaseUnits(intent.amount, intent.settlementToken.decimals)
  if (!quote) return output

  if (!settlesInvoice(quote, intent)) {
    throw new EscrowMismatchError(
      `quote for intent ${quote.intentId} does not settle ${intent.amount} ${intent.currency} of ` +
        `intent ${intent.id}`,
    )
  }
  if (quote.outputToken.address !== intent.settlementToken.address) {
    throw new EscrowMismatchError(
      `quote pays out ${quote.outputToken.symbol}, but the escrow holds ` +
        `${intent.settlementToken.symbol}`,
    )
  }
  if (quote.refundTo !== request.payer) {
    throw new EscrowMismatchError(
      `quote refunds unspent input to ${quote.refundTo}, not to the payer ${request.payer}`,
    )
  }
  return assertBaseUnits(quote.exactOutput, "escrowed amount")
}

async function resolveWindow(
  request: EscrowRequest,
): Promise<{ fromClaimable: number; untilClaimable: number }> {
  const { window, chain } = request
  if (!("seconds" in window)) {
    const fromClaimable = assertSeconds(window.fromClaimable, "fromClaimable")
    const untilClaimable = assertSeconds(window.untilClaimable, "untilClaimable")
    if (untilClaimable <= fromClaimable) {
      throw new RangeError(`claim window ${fromClaimable}-${untilClaimable} is empty`)
    }
    return { fromClaimable, untilClaimable }
  }

  const seconds = assertSeconds(window.seconds, "window seconds")
  if (seconds === 0) throw new RangeError("a claim window of 0 seconds is empty")
  if (!chain) {
    throw new EscrowChainUnavailableError(
      `a ${seconds}s window closes on the L2 clock, which only a node can read`,
      null,
    )
  }
  const head = assertSeconds(await chain.headTimestamp(), "L2 head timestamp")
  return { fromClaimable: 0, untilClaimable: head + seconds }
}

/**
 * Build the escrow deposit for an intent and, when a chain is configured, submit it. Advances the
 * intent to `escrowed` only after the deposit is in. A throw leaves the intent where it was; the
 * caller decides whether that is a retry or a `failed`.
 */
export async function createEscrow(request: EscrowRequest): Promise<Escrow> {
  const { intent, invoice, binding, payer } = request

  // Before anything moves: an intent that cannot reach `escrowed` must not be funded.
  transition(intent.state, "escrowed")

  const amount = payableAmount(request)
  // Fails before funding rather than after: an invoice with no usable From has nowhere to send the link.
  replyToAddress(invoice)
  const window = await resolveWindow(request)

  const { proofRegistry } = binding
  if (!proofRegistry) {
    throw new EscrowBindingUnavailableError(
      "the manifest publishes no paylinkProofRegistry, so an email escrow cannot be funded",
    )
  }

  const deposit: EscrowDeposit = {
    contract: ESCROW_CONTRACT,
    amount: exactOutput(request),
    proofRegistry,
    oidcKeyRegistry: binding.oidcKeyRegistry,
    emailHash: intent.commitment.payee,
    fromClaimable: window.fromClaimable,
    untilClaimable: window.untilClaimable,
    tokenAddress: intent.settlementToken.address,
    sender: payer,
    commitment: intent.commitment.commitment,
    evidence: amount.evidence,
  }

  if (!request.chain) {
    throw new EscrowChainUnavailableError(
      `${ESCROW_CONTRACT}.deposit(${escrowDepositArgs(deposit).join(", ")}) is built for intent ` +
        `${intent.id} and has nowhere to go`,
      deposit,
    )
  }

  const result = await request.chain.deposit(deposit, request.invoiceWitness)

  // Money has moved. A bad claim origin or paylink url now strands funds in a real escrow, so it
  // is reported as that rather than as a link that failed to render.
  let link: ClaimLink
  try {
    link = buildClaimLink({
      intentId: intent.id,
      invoice,
      commitment: intent.commitment,
      escrowAddress: result.escrowAddress,
      partialAddress: result.partialAddress,
      secret: result.secret,
      token: intent.settlementToken,
      amount: deposit.amount,
      claimableFrom: deposit.fromClaimable,
      claimableUntil: deposit.untilClaimable,
      paylinkUrl: result.paylinkUrl,
      claimOrigin: request.claimOrigin,
      walletOrigin: request.walletOrigin,
    })
  } catch (cause) {
    throw new EscrowLinkError(deposit, result, cause)
  }

  return {
    intent: advance(intent, "escrowed"),
    deposit,
    txHash: result.txHash,
    link,
    ...(result.block !== undefined ? { block: result.block } : {}),
    ...(result.sendMs !== undefined ? { sendMs: result.sendMs } : {}),
  }
}
