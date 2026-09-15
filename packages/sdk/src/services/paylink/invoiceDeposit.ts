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
  /**
   * What the claim pulls, in token base units: the DAI whose worst swap still yields Bridge's
   * source amount, the processor tip, the portal cut and the relayer tip (`invoiceFunded`).
   */
  funded: bigint
  /** The L1 `SwapEscrowFactory` the withdrawal's swap escrow derives from. */
  swapFactory: bigint
  /** DAI that escrow pays whoever runs the swap. */
  relayerTip: bigint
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
    terms.swapFactory,
    terms.relayerTip,
    terms.dkimKeyHash,
    terms.bridgeKeyHash,
  ])
}

/** `SwapEscrow.BPS_DENOMINATOR` and `STABLE_MAX_SLIPPAGE_BPS`: the escrow's worst rate. */
export const INVOICE_SWAP_BPS = 10_000n
export const INVOICE_SWAP_SLIPPAGE_BPS = 100n

/** The least DAI whose worst swap still yields `source` USDC (both in 18 places). */
export function invoiceSwapInput(source: bigint): bigint {
  const floor = INVOICE_SWAP_BPS - INVOICE_SWAP_SLIPPAGE_BPS
  return (source * INVOICE_SWAP_BPS + floor - 1n) / floor
}

/** What L1 takes off a withdrawal before the swap escrow sees it. */
export interface InvoiceDeductions {
  tip: bigint
  cut: bigint
}

/** `InvoiceTerms.funded`: the swap input, what the portal takes, and what the escrow keeps. */
export function invoiceFunded(source: bigint, deductions: InvoiceDeductions, relayerTip: bigint): bigint {
  return invoiceSwapInput(source) + deductions.tip + deductions.cut + relayerTip
}

/** The intent id as `payoutAttest::hash::pack_le` packs it: byte length, then 31 bytes a field, little-endian. */
export function packIntent(intentId: string): {
  intentLen: bigint
  intent: [bigint, bigint, bigint]
} {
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
  swap_factory: terms.swapFactory,
  relayer_tip: terms.relayerTip,
  dkim_key_hash: terms.dkimKeyHash,
  bridge_key_hash: terms.bridgeKeyHash,
})
