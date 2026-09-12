/**
 * What a `PaylinkInvoice` address commits to, mirrored from `paylink_invoice/src/terms.nr`.
 *
 * The terms are the escrow's salt, so its address IS the payment: who pays, the payee's domain, the
 * account, the invoiced total and currency, the Bridge intent, the funded amount, and the two keys
 * the proofs must be signed under. The payer resolves the supplier's DKIM key over DNS when it reads
 * the invoice and holds Bridge's webhook key as configuration; funding the address is committing to
 * both, and the claim re-asserts each against the proof it verifies.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"

/** The invoice's arguments and capsules, as the extension's `prove/tree/witness` builds them. */
export interface InvoiceDepositWitness {
  /** Seconds. The clock the DKIM `x=` is held to. */
  now: bigint
  leafCount: number
  /** Set for `deposit_with_pdf_invoice`. */
  pageRootCount?: number
  dkim: string[]
  candidates: string[]
  capsules: { slot: number; fields: string[] }[]
}

/** `payoutAttest`'s `lower_code`: lowercased and packed big-endian. */
export const packCode = (code: string): bigint =>
  BigInt(`0x${Buffer.from(code.toLowerCase(), "ascii").toString("hex")}`)

/** "invoice-terms". `terms::TERMS_TAG`. */
export const TERMS_TAG = 0x696e766f6963652d7465726d73n

/** `terms::InvoiceTerms`: what a `PaylinkInvoice` address commits to through its salt. */
export interface InvoiceTerms {
  payer: bigint
  token: bigint
  payeeDomainHash: bigint
  ibanHash: bigint
  invoiceMinor: bigint
  /** ISO-4217, packed big-endian upper case, as the invoice leaves publish a figure's. */
  currency: bigint
  /** The Bridge intent, as `payoutAttest` packs it: byte length, then 31 bytes a field. */
  intentLen: bigint
  intent: [bigint, bigint, bigint]
  /** Bridge's source amount, the processor tip and the portal cut, in token base units. */
  funded: bigint
  /** `invoice_dkim::dkim_key_hash` of the key the invoice must be signed under. */
  dkimKeyHash: bigint
  /** `payoutAttest::webhook::bridge_key_hash` of the key the transfer must be signed under. */
  bridgeKeyHash: bigint
}

/** `InvoiceTerms::hash`, and so the escrow's salt. */
export async function invoiceTermsHash(terms: InvoiceTerms): Promise<Fr> {
  return poseidon2Hash([
    TERMS_TAG,
    terms.payer,
    terms.token,
    terms.payeeDomainHash,
    terms.ibanHash,
    terms.invoiceMinor,
    terms.currency,
    terms.intentLen,
    ...terms.intent,
    terms.funded,
    terms.dkimKeyHash,
    terms.bridgeKeyHash,
  ])
}

/** The intent id as `payoutAttest::hash::pack_le` packs it: byte length, then 31 bytes a field, little-endian. */
export function packIntent(intentId: string): { intentLen: bigint; intent: [bigint, bigint, bigint] } {
  const bytes = Buffer.from(intentId, "utf8")
  if (bytes.length > 64) throw new Error(`intent id is ${bytes.length} bytes, over 64`)
  const field = (i: number) => {
    let acc = 0n
    for (let j = 30; j >= 0; j -= 1) acc = acc * 256n + BigInt(bytes[i * 31 + j] ?? 0)
    return acc
  }
  return { intentLen: BigInt(bytes.length), intent: [field(0), field(1), field(2)] }
}

/** `InvoiceTerms` as the ABI takes the struct. */
export const invoiceTermsArg = (terms: InvoiceTerms) => ({
  payer: terms.payer,
  token: terms.token,
  payee_domain_hash: terms.payeeDomainHash,
  iban_hash: terms.ibanHash,
  invoice_minor: terms.invoiceMinor,
  currency: terms.currency,
  intent_len: terms.intentLen,
  intent: terms.intent,
  funded: terms.funded,
  dkim_key_hash: terms.dkimKeyHash,
  bridge_key_hash: terms.bridgeKeyHash,
})
