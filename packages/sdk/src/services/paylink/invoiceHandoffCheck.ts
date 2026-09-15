/**
 * What a wallet holds a handoff link to before it funds anything.
 *
 * The escrow verifies all of this in circuit, but a wallet that discovers a mismatch there has
 * already proved a transaction. These are the same equalities, run on the public inputs first, so a
 * link that pays the wrong account or pulls the wrong amount is refused while it is still free.
 *
 * Two of them are the wallet's alone and have no in-circuit twin, because the circuit never sees a
 * string: the payee domain and the account printed on screen are hashed here and held against the
 * terms about to be funded, so a link cannot show one supplier while paying another.
 *
 * `funded` is the figure that matters most — it is what `fund` pulls out of the payer — so it is
 * recomputed from Bridge's own signed source amount plus what L1 takes on the way, never believed.
 */

import type { AztecAddress } from "@aztec/stdlib/aztec-address"

import {
  invoiceFunded,
  packCode,
  packIntent,
  type InvoiceDeductions,
  type InvoiceTerms,
} from "./invoiceDeposit.js"
import type { InvoiceClientHandoffLink, InvoiceHandoffLink } from "./invoiceHandoffLink.js"
import {
  depositAddressFromFields,
  payeeDomainHash,
  packCurrency,
  payoutCommitment,
  payoutDestinationHash,
} from "./invoiceTermsNames.js"

/** `PayoutClaim`'s public inputs, in proof order. `paylink_invoice::payout::read`. */
export const PAYOUT_PUBLIC_INPUTS = 13

export const PAYOUT_INPUT = {
  bridgeKeyHash: 0,
  ibanHash: 1,
  depositAddressLen: 2,
  depositAddressWords: 3,
  depositAddressHash: 6,
  commitment: 7,
  destinationMinor: 8,
  destinationCurrency: 9,
  sourceAmount: 10,
  sourceCurrency: 11,
  sourceRail: 12,
} as const

/** Every way a link can fail to be the payment it claims to be. Each is shown to the payer. */
export type HandoffRefusal =
  | "the payout proof is not this circuit's"
  | "the payout proof is signed by another key"
  | "the payout proof names another account"
  | "the link shows an account the terms do not pay"
  | "the link shows a supplier the terms do not pay"
  | "the payout reference is not this intent's"
  | "the payout proof names another figure"
  | "the payout proof is in another currency"
  | "the escrow would not hold what Bridge asks to be sent"
  | "the link names another swap factory"
  | "the payout proof funds another address"
  | "the link shows another invoice amount or currency"
  | "the link shows other funding instructions"

export class InvoiceHandoffRefused extends Error {
  constructor(readonly refusal: HandoffRefusal, readonly detail?: string) {
    super(detail ? `${refusal}: ${detail}` : refusal)
    this.name = "InvoiceHandoffRefused"
  }
}

const refuse = (refusal: HandoffRefusal, detail?: string): never => {
  throw new InvoiceHandoffRefused(refusal, detail)
}

function decimalUnits(value: string, places: number): bigint | null {
  if (!/^\d+(\.\d+)?$/.test(value)) return null
  const [whole, fraction = ""] = value.split(".")
  if (fraction.replace(/0+$/, "").length > places) return null
  return BigInt(whole! + fraction.slice(0, places).padEnd(places, "0"))
}

/**
 * The terms this wallet would fund: the link's, with this wallet as the payer. The payer is not a
 * link field, so the address derived from these is one only this wallet can fund and refund.
 */
export function invoiceTermsFor(link: InvoiceHandoffLink, payer: AztecAddress): InvoiceTerms {
  const { terms } = link
  return {
    payer: payer.toBigInt(),
    token: BigInt(terms.token),
    payeeDomainHash: BigInt(terms.payeeDomainHash),
    ibanHash: BigInt(terms.ibanHash),
    invoiceMinor: BigInt(terms.invoiceMinor),
    currency: BigInt(terms.currency),
    ...packIntent(terms.intentId),
    funded: BigInt(terms.funded),
    swapFactory: BigInt(terms.swapFactory),
    relayerTip: BigInt(terms.relayerTip),
    dkimKeyHash: BigInt(terms.dkimKeyHash),
    bridgeKeyHash: BigInt(terms.bridgeKeyHash),
  }
}

/** What L1 takes off a withdrawal on its way to the swap escrow. */
export type WithdrawalDeductions = InvoiceDeductions

/** Derive the dedicated escrow's terms in the payer's client, then validate the displayed payment. */
export async function completeInvoiceHandoff(args: {
  link: InvoiceClientHandoffLink
  token: string
  /** The deployment's `SwapEscrowFactory`, 0x-prefixed. */
  swapFactory: string
  relayerTip: bigint
  publicInputs: readonly string[]
  deductions: WithdrawalDeductions
}): Promise<InvoiceHandoffLink> {
  const { link, token, swapFactory, relayerTip, publicInputs, deductions } = args
  if (publicInputs.length !== PAYOUT_PUBLIC_INPUTS) refuse("the payout proof is not this circuit's")
  const at = (i: number) => BigInt(publicInputs[i]!).toString()
  const resolved: InvoiceHandoffLink = {
    ...link,
    terms: {
      token,
      payeeDomainHash: (await payeeDomainHash(link.show.payeeDomain)).toString(),
      ibanHash: at(PAYOUT_INPUT.ibanHash),
      invoiceMinor: at(PAYOUT_INPUT.destinationMinor),
      currency: at(PAYOUT_INPUT.destinationCurrency),
      intentId: link.invoice.intentId,
      funded: invoiceFunded(
        BigInt(at(PAYOUT_INPUT.sourceAmount)),
        deductions,
        relayerTip,
      ).toString(),
      swapFactory,
      relayerTip: relayerTip.toString(),
      dkimKeyHash: link.invoice.dkimKeyHash,
      bridgeKeyHash: at(PAYOUT_INPUT.bridgeKeyHash),
    },
  }
  await checkInvoiceHandoff({ link: resolved, swapFactory, publicInputs, deductions })
  return resolved
}

/**
 * Hold the link and the payout proof to each other and to the terms. Throws on the first
 * disagreement, naming the value that moved; returns the deposit address the proof publishes,
 * which is where the claim will send the money.
 */
export async function checkInvoiceHandoff(args: {
  link: InvoiceHandoffLink
  /** The deployment's `SwapEscrowFactory`: a link naming any other would route the swap elsewhere. */
  swapFactory: string
  /** `PayoutClaim`'s public inputs, as the service served them. */
  publicInputs: readonly string[]
  deductions: WithdrawalDeductions
}): Promise<string> {
  const { link, swapFactory, publicInputs, deductions } = args
  const { terms, show } = link
  if (publicInputs.length !== PAYOUT_PUBLIC_INPUTS) {
    refuse("the payout proof is not this circuit's", `${publicInputs.length} public inputs`)
  }
  const at = (i: number) => BigInt(publicInputs[i]!)

  if (at(PAYOUT_INPUT.bridgeKeyHash) !== BigInt(terms.bridgeKeyHash)) {
    refuse("the payout proof is signed by another key")
  }
  if (at(PAYOUT_INPUT.ibanHash) !== BigInt(terms.ibanHash)) {
    refuse("the payout proof names another account")
  }

  // The two the circuit cannot make: what the payer is shown has to hash to what they fund.
  if ((await payoutDestinationHash(show.destination)) !== BigInt(terms.ibanHash)) {
    refuse("the link shows an account the terms do not pay")
  }
  if ((await payeeDomainHash(show.payeeDomain)) !== BigInt(terms.payeeDomainHash)) {
    refuse("the link shows a supplier the terms do not pay")
  }

  const commitment = await payoutCommitment(terms.intentId, BigInt(terms.ibanHash))
  if (at(PAYOUT_INPUT.commitment) !== commitment) {
    refuse("the payout reference is not this intent's")
  }
  if (at(PAYOUT_INPUT.destinationMinor) !== BigInt(terms.invoiceMinor)) {
    refuse(
      "the payout proof names another figure",
      `${at(PAYOUT_INPUT.destinationMinor)} against ${terms.invoiceMinor}`,
    )
  }
  if (at(PAYOUT_INPUT.destinationCurrency) !== BigInt(terms.currency)) {
    refuse("the payout proof is in another currency")
  }

  // The invoice circuits express GBP, EUR and USD in cents; payoutAttest uses 18 source places.
  if (
    !/^(GBP|EUR|USD)$/.test(show.invoiced.currency) ||
    packCurrency(show.invoiced.currency) !== BigInt(terms.currency) ||
    decimalUnits(show.invoiced.value, 2) !== BigInt(terms.invoiceMinor)
  ) {
    refuse("the link shows another invoice amount or currency")
  }
  if (
    !/^[a-z]+$/i.test(show.deposit.currency) ||
    !/^[a-z]+$/i.test(show.deposit.chain) ||
    packCode(show.deposit.currency) !== at(PAYOUT_INPUT.sourceCurrency) ||
    packCode(show.deposit.chain) !== at(PAYOUT_INPUT.sourceRail) ||
    decimalUnits(show.deposit.amount, 18) !== at(PAYOUT_INPUT.sourceAmount)
  ) {
    refuse("the link shows other funding instructions")
  }

  if (BigInt(terms.swapFactory) !== BigInt(swapFactory)) {
    refuse("the link names another swap factory", `${terms.swapFactory} against ${swapFactory}`)
  }
  const funded = invoiceFunded(at(PAYOUT_INPUT.sourceAmount), deductions, BigInt(terms.relayerTip))
  if (funded !== BigInt(terms.funded)) {
    refuse(
      "the escrow would not hold what Bridge asks to be sent",
      `Bridge signed ${at(PAYOUT_INPUT.sourceAmount)}, so the escrow needs ${funded}, ` +
        `and the link says ${terms.funded}`,
    )
  }

  const address = depositAddressFromFields(at(PAYOUT_INPUT.depositAddressLen), [
    at(PAYOUT_INPUT.depositAddressWords),
    at(PAYOUT_INPUT.depositAddressWords + 1),
    at(PAYOUT_INPUT.depositAddressWords + 2),
  ])
  if (address !== show.deposit.toAddress.toLowerCase()) {
    refuse("the payout proof funds another address", `${address} against ${show.deposit.toAddress}`)
  }
  return address
}
