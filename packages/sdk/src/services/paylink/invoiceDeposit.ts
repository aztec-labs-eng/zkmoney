/**
 * What `PaylinkEmail`'s invoice deposits take beyond a plain deposit: the invoice's witness, and the
 * operator's admission of the DKIM key it was signed under (`paylink_email/src/admission.nr`).
 *
 * The escrow holds one operator key and checks a Schnorr signature over the signing key, so admitting
 * a key is a signature the deposit carries: nothing is published and nothing is called.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import { GrumpkinScalar, type Point } from "@aztec/foundation/curves/grumpkin"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"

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

/** "dkim-admit". `admission::DKIM_ADMISSION_TAG`. */
export const DKIM_ADMISSION_TAG = 0x646b696d2d61646d6974n

/** The sandbox operator. Published, like every sandbox key; `admission::DKIM_OPERATOR_KEY` is its public half. */
export const SANDBOX_DKIM_OPERATOR_SECRET =
  "0x0000000000000000000000000000000000000000000000000000000000d0d0d0"

/** The chain an admission is good on, as the escrow reads `chain_id()` and `version()`. */
export interface AdmissionChain {
  chainId: bigint
  version: bigint
}

export interface DkimAdmission {
  /** Unix seconds. The deposit's include-by timestamp is capped at it. */
  expiry: bigint
  /** `[s.lo, s.hi, e.lo, e.hi]`, as the escrow reads a Schnorr signature. */
  signature: [Fr, Fr, Fr, Fr]
}

export const operatorSecret = (hex: string): GrumpkinScalar => GrumpkinScalar.fromHexString(hex)

export function dkimOperatorKey(secret: GrumpkinScalar): Promise<Point> {
  return new Schnorr().computePublicKey(secret)
}

/** `admission::admission_message`. */
export function dkimAdmissionMessage(
  keyHash: bigint,
  expiry: bigint,
  chain: AdmissionChain,
): Promise<Fr> {
  return poseidon2Hash([DKIM_ADMISSION_TAG, chain.chainId, chain.version, keyHash, expiry])
}

/** Admit `keyHash` (`dkimKeyHashOf(d=, modulus)`) until `expiry` on `chain`. */
export async function signDkimAdmission(
  secret: GrumpkinScalar,
  keyHash: bigint,
  expiry: bigint,
  chain: AdmissionChain,
): Promise<DkimAdmission> {
  const message = await dkimAdmissionMessage(keyHash, expiry, chain)
  const signature = await new Schnorr().constructSignature(message, secret)
  return { expiry, signature: signature.toLimbFields() }
}

/** "bridge-admit". `admission::BRIDGE_ADMISSION_TAG`. */
export const BRIDGE_ADMISSION_TAG = 0x6272696467652d61646d6974n

/** `admission::bridge_admission_message`. */
export function bridgeAdmissionMessage(
  keyHash: bigint,
  expiry: bigint,
  chain: AdmissionChain,
): Promise<Fr> {
  return poseidon2Hash([BRIDGE_ADMISSION_TAG, chain.chainId, chain.version, keyHash, expiry])
}

/** Admit a Bridge webhook key (`payoutAttest`'s `bridge_key_hash`) until `expiry` on `chain`. */
export async function signBridgeAdmission(
  secret: GrumpkinScalar,
  keyHash: bigint,
  expiry: bigint,
  chain: AdmissionChain,
): Promise<DkimAdmission> {
  const message = await bridgeAdmissionMessage(keyHash, expiry, chain)
  const signature = await new Schnorr().constructSignature(message, secret)
  return { expiry, signature: signature.toLimbFields() }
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
})
