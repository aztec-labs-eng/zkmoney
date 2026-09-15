/**
 * The invoice escrow, whose address commits to the payment: `PaylinkInvoice`.
 *
 * The salt is `InvoiceTerms::hash` over who pays, the payee's domain, the account, the invoiced
 * total and currency, the Bridge intent, the funded amount and the two signing keys the proofs must
 * carry, so the escrow cannot be talked into paying anything else — `fund` and `claim` both
 * re-derive it from the terms they are handed and hold the instance to it.
 *
 * `fund` pulls the funded amount. `claim` carries the invoice's leaves and Bridge's payout proof,
 * and withdraws to the deposit address the proof publishes. Both are built here; a caller batches
 * them into one transaction or sends them apart.
 */

import type { ContractArtifact } from "@aztec/aztec.js/abi"
import { Contract, type ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { Capsule } from "@aztec/stdlib/tx"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { invoiceTermsArg, invoiceTermsHash, type InvoiceTerms } from "./invoiceDeposit.js"
import { registerPaylinkContractWithKeys, type PaylinkKeyMaterial } from "./paylinkKeys.js"

/** `payout::PAYOUT_CAPSULE_SLOT`: the payout key, then its proof. */
export const PAYOUT_CAPSULE_SLOT = 0x20000

/** What the page proved about Bridge's transfer, as the escrow verifies it. */
export interface PayoutProofArgs {
  /** `PayoutClaim`'s thirteen public inputs, in proof order. */
  publicInputs: string[]
  proofFields: string[]
  vk: { fields: string[] }
}

/** The invoice's own arguments and capsules, as `prove/tree/witness` builds them. */
export interface InvoiceClaimWitness {
  format?: "pdf-bound-v3"
  now: bigint
  leafCount: number
  /** Set for `claim_pdf`. */
  pageRootCount?: number
  dkim: string[]
  candidates: string[]
  capsules: { slot: number; fields: string[] }[]
}

const fields = (values: readonly string[]) => values.map((v) => Fr.fromHexString(v))

/** The escrow this payment must run at: salt `InvoiceTerms::hash`, keys from the payer's secret. */
export async function invoiceEscrowInstance(args: {
  artifact: ContractArtifact
  terms: InvoiceTerms
  keys: PaylinkKeyMaterial
}): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(args.artifact, {
    salt: await invoiceTermsHash(args.terms),
    publicKeys: args.keys.publicKeys,
  })
}

/** Register the escrow and its key material, so the PXE can spend what the escrow holds. */
export async function registerInvoiceEscrow(args: {
  wallet: ObsidionWallet
  instance: ContractInstanceWithAddress
  artifact: ContractArtifact
  keys: PaylinkKeyMaterial
}): Promise<void> {
  await registerPaylinkContractWithKeys({
    wallet: args.wallet,
    instance: args.instance,
    artifact: args.artifact,
    keyMaterial: args.keys,
  })
  // The escrow tags its own notes; this is what makes them scannable from the payer's PXE.
  await args.wallet.registerSender(args.instance.address)
}

/** `fund`: the payer's pull. Needs the payer's authwit over the token transfer. */
export function fundInvoiceEscrow(escrow: Contract, terms: InvoiceTerms): ContractFunctionInteraction {
  return escrow.methods.fund!(invoiceTermsArg(terms))
}

/**
 * `claim` (or `claim_pdf`): the invoice and Bridge's proof, with the leaves and the payout proof
 * riding as capsules.
 */
export function claimInvoiceEscrow(args: {
  escrow: Contract
  terms: InvoiceTerms
  invoice: InvoiceClaimWitness
  payout: PayoutProofArgs
}): ContractFunctionInteraction {
  const { escrow, terms, invoice, payout } = args
  const pdf = invoice.pageRootCount !== undefined
  if (pdf) {
    if (invoice.format !== "pdf-bound-v3") throw new Error("PDF claims require the complete pdf-bound-v3 proof")
    if (!Number.isInteger(invoice.pageRootCount) || invoice.pageRootCount! < 1 || invoice.pageRootCount! > 4)
      throw new Error("PDF claims require one to four complete page proofs")
  } else if (invoice.format !== undefined) {
    throw new Error("A PDF proof must specify its page count")
  }
  const head = [invoiceTermsArg(terms), invoice.now]
  const tail = [fields(invoice.dkim), fields(invoice.candidates), fields(payout.publicInputs)]
  const call =
    !pdf
      ? escrow.methods.claim!(...head, invoice.leafCount, ...tail)
      : escrow.methods.claim_pdf!(...head, invoice.pageRootCount, ...tail)

  return call.with({
    capsules: [
      ...invoice.capsules.map(
        (c) => new Capsule(escrow.address, new Fr(c.slot), fields(c.fields)),
      ),
      new Capsule(escrow.address, new Fr(PAYOUT_CAPSULE_SLOT), [
        ...fields(payout.vk.fields),
        ...fields(payout.proofFields),
      ]),
    ],
  })
}

/** `refund`: the payer takes back what no claim spent. */
export function refundInvoiceEscrow(
  escrow: Contract,
  payer: AztecAddress,
  terms: InvoiceTerms,
  authwitNonce: Fr = Fr.ZERO,
): ContractFunctionInteraction {
  return escrow.methods.refund!(payer, invoiceTermsArg(terms), authwitNonce)
}

/** The escrow, as a contract to build calls on. */
export const invoiceEscrowContract = (
  instance: ContractInstanceWithAddress,
  artifact: ContractArtifact,
  wallet: ObsidionWallet,
): Contract => Contract.at(instance.address, artifact, wallet)
