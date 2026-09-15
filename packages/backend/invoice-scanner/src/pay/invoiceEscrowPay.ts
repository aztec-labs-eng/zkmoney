/**
 * Paying one invoice to the bank account it names, out of an escrow whose address IS the payment.
 *
 * Bridge is asked for a transfer first, so the intent, the account and the figures are fixed before
 * anything moves. The escrow's terms are hashed into its salt, so the address the payer funds can
 * only pay that invoice, to that account, for that transfer. The page proves Bridge's signed
 * delivery; this service rebuilds the invoice's own proof; one transaction funds the escrow and
 * claims it, and the withdrawal lands on the deposit address Bridge named.
 *
 * What the escrow checks is in `paylink_invoice/src/settle.nr`. What this module owes it is a
 * faithful `funded` (`invoiceFunded`: the DAI whose worst swap yields Bridge's source amount, plus
 * the processor tip, the portal's funding cut and the swap escrow's relayer tip, in base units) and
 * the two signing keys the terms commit to, so the address itself refuses a proof made under any
 * other key.
 */

import type { DepositInstruction } from "./payout.js"
import type { InvoiceWitness } from "./invoiceDeposit.js"
import { toBaseUnits, type TokenRef } from "./token.js"
import { INVOICE_SWAP_RELAYER_TIP } from "@obsidion/core/constants"
import { invoiceFunded } from "@obsidion/sdk"

/** `payoutAttest::SOURCE_PLACES`: the source amount is published in the token's base units. */
export const SOURCE_PLACES = 18

/** What the page proved about Bridge's delivery, as the escrow verifies it. */
export interface PayoutProofBody {
  /** `PayoutClaim`'s thirteen public inputs, in proof order. */
  publicInputs: string[]
  proofFields: string[]
  vk: { fields: string[]; hash: string }
}

/** `terms::InvoiceTerms`, as the service computes it. Its hash is the escrow's salt. */
export interface InvoiceTermsInput {
  payer: string
  token: string
  payeeDomainHash: string
  ibanHash: string
  invoiceMinor: bigint
  currency: bigint
  intentId: string
  funded: bigint
  /** The L1 `SwapEscrowFactory` the withdrawal's swap escrow derives from, 0x-prefixed. */
  swapFactory: string
  /** DAI that escrow pays whoever runs the swap. */
  relayerTip: bigint
  /** The key the invoice must be signed under, as its own proof publishes `signer_key_hash`. */
  dkimKeyHash: bigint
  /** The key Bridge's transfer must be signed under, as the payout proof publishes it. */
  bridgeKeyHash: bigint
}

/** The refusals this module raises before anything is sent. */
export type InvoicePayRefusal =
  | "the payout proof is not for this transfer"
  | "the payout proof names another account"
  | "the payout proof names another figure"
  | "the deposit instruction is in another currency"
  | "the escrow cannot fund this transfer"
  | "the payout proof is signed by another key"

export class InvoicePayRefused extends Error {
  constructor(readonly refusal: InvoicePayRefusal, readonly detail?: string) {
    super(detail ? `${refusal}: ${detail}` : refusal)
    this.name = "InvoicePayRefused"
  }
}

/** Where the claim goes. Absent means no chain is configured, which is a loud failure. */
export interface InvoicePayChain {
  headTimestamp(): Promise<number>
  /** The funding token, whose base units every figure here is in. */
  token: TokenRef
  payer: string
  /** The deployment's L1 `SwapEscrowFactory`, 0x-prefixed. */
  swapFactory: string
  /** What the portal deducts before the swap escrow: the flat processor tip and the funding cut. */
  withdrawalDeductions(): Promise<{ tip: bigint; cut: bigint }>
  /** One transaction: fund the escrow at the terms' address and claim it to the swap escrow that pays `deposit.toAddress`. */
  payInvoice(args: {
    terms: InvoiceTermsInput
    invoice: InvoiceWitness
    payout: PayoutProofBody
  }): Promise<{
    escrowAddress: string
    txHash: string
    block?: number
    sendMs?: number
    /** Calls the ClaimFPC dispatched, when the payment was sponsored. */
    sponsored?: number
    /** What the fee payer was charged, in fee-juice base units, off the mined receipt. */
    feePaid?: string
  }>
}

/** ISO-4217 packed big-endian, as the invoice leaves and the payout circuit both write it. */
export const packCurrency = (code: string): bigint =>
  BigInt(`0x${Buffer.from(code.toUpperCase(), "ascii").toString("hex")}`)

/** A decimal at two places, as the leaves publish a figure. */
export function minorUnits(decimal: string): bigint {
  const found = /^(\d+)(?:\.(\d+))?$/.exec(decimal)
  if (!found) throw new InvoicePayRefused("the payout proof names another figure", decimal)
  const [, whole, fraction = ""] = found
  return BigInt(whole! + fraction.padEnd(2, "0").slice(0, 2))
}

/**
 * What the payer funds: the DAI whose worst swap still yields what Bridge asks to be sent, plus
 * what L1 takes on the way and what the swap escrow keeps for its relayer. The escrow holds the
 * same bound against the amount the proof publishes, so a figure invented here stops the claim
 * rather than paying the wrong amount.
 */
export function fundedAmount(args: {
  deposit: DepositInstruction
  deductions: { tip: bigint; cut: bigint }
}): bigint {
  const source = BigInt(toBaseUnits(args.deposit.amount, SOURCE_PLACES))
  return invoiceFunded(source, args.deductions, INVOICE_SWAP_RELAYER_TIP)
}

/** The payout proof's public inputs, in `PayoutClaim` order. */
const PAYOUT = {
  bridgeKeyHash: 0,
  ibanHash: 1,
  commitment: 7,
  destinationMinor: 8,
  destinationCurrency: 9,
  sourceAmount: 10,
} as const

/**
 * Hold the page's proof to this payment before the escrow does. Every check here is one the escrow
 * repeats in circuit; failing early means nothing is sent and the payer is told which value moved.
 */
export function assertPayoutMatches(args: {
  payout: PayoutProofBody
  /** Only what is actually compared, so the handoff path can check terms that carry no payer. */
  terms: Pick<InvoiceTermsInput, "bridgeKeyHash" | "ibanHash" | "invoiceMinor" | "currency">
  deposit: DepositInstruction
}): void {
  const { payout, terms, deposit } = args
  const at = (i: number) => BigInt(payout.publicInputs[i]!)
  if (payout.publicInputs.length !== 13) {
    throw new InvoicePayRefused(
      "the payout proof is not for this transfer",
      `${payout.publicInputs.length} public inputs`,
    )
  }
  if (at(PAYOUT.bridgeKeyHash) !== terms.bridgeKeyHash) {
    throw new InvoicePayRefused(
      "the payout proof is signed by another key",
      `${at(PAYOUT.bridgeKeyHash)} against ${terms.bridgeKeyHash}`,
    )
  }
  if (at(PAYOUT.ibanHash) !== BigInt(terms.ibanHash)) {
    throw new InvoicePayRefused("the payout proof names another account")
  }
  if (at(PAYOUT.destinationMinor) !== terms.invoiceMinor) {
    throw new InvoicePayRefused(
      "the payout proof names another figure",
      `${at(PAYOUT.destinationMinor)} against ${terms.invoiceMinor}`,
    )
  }
  if (at(PAYOUT.destinationCurrency) !== terms.currency) {
    throw new InvoicePayRefused(
      "the deposit instruction is in another currency",
      `${at(PAYOUT.destinationCurrency)} against ${terms.currency}`,
    )
  }
  const source = BigInt(toBaseUnits(deposit.amount, SOURCE_PLACES))
  if (at(PAYOUT.sourceAmount) !== source) {
    throw new InvoicePayRefused(
      "the escrow cannot fund this transfer",
      `Bridge signed ${at(PAYOUT.sourceAmount)}, the instruction says ${source}`,
    )
  }
}

export interface InvoicePayRequest {
  intentId: string
  deposit: DepositInstruction
  /** The commitment's payee field: the From domain the invoice must prove. */
  payeeDomainHash: string
  /** `ibanHash` as the payout proof publishes it, and as the invoice's own proof must. */
  ibanHash: string
  /** The Bridge webhook key this service accepts deliveries under, as the circuit names it. */
  bridgeKeyHash: bigint
  invoice: InvoiceWitness
  payout: PayoutProofBody
  chain: InvoicePayChain
}

export interface InvoicePayResult {
  escrowAddress: string
  txHash: string
  terms: InvoiceTermsInput
  block?: number
  sendMs?: number
  /** Calls the ClaimFPC dispatched, when the payment was sponsored. */
  sponsored?: number
  /** What the fee payer was charged, in fee-juice base units. */
  feePaid?: string
}

/** Build the terms, hold the proof to them, and send the one transaction that pays the invoice. */
export async function payInvoiceThroughEscrow(
  request: InvoicePayRequest,
): Promise<InvoicePayResult> {
  const { chain, deposit } = request
  const deductions = await chain.withdrawalDeductions()
  const terms: InvoiceTermsInput = {
    payer: chain.payer,
    token: chain.token.address,
    payeeDomainHash: request.payeeDomainHash,
    ibanHash: request.ibanHash,
    invoiceMinor: minorUnits(deposit.invoiced.amount),
    currency: packCurrency(deposit.invoiced.currency),
    intentId: request.intentId,
    funded: fundedAmount({ deposit, deductions }),
    swapFactory: chain.swapFactory,
    relayerTip: INVOICE_SWAP_RELAYER_TIP,
    // The invoice's own key, as this service resolved it over DNS when it rebuilt the witness.
    dkimKeyHash: request.invoice.dkimKeyHash,
    bridgeKeyHash: request.bridgeKeyHash,
  }
  assertPayoutMatches({ payout: request.payout, terms, deposit })

  const sent = await chain.payInvoice({
    terms,
    invoice: request.invoice,
    payout: request.payout,
  })
  return {
    escrowAddress: sent.escrowAddress,
    txHash: sent.txHash,
    terms,
    ...(sent.block !== undefined ? { block: sent.block } : {}),
    ...(sent.sendMs !== undefined ? { sendMs: sent.sendMs } : {}),
    ...(sent.sponsored !== undefined ? { sponsored: sent.sponsored } : {}),
    ...(sent.feePaid !== undefined ? { feePaid: sent.feePaid } : {}),
  }
}
