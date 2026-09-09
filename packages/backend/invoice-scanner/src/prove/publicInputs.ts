/**
 * Reading a proof's public inputs back into the vocabulary the digest stores.
 *
 * Two conversions and nothing else. The circuit publishes the total in minor units, so the decimal
 * a person reads is derived here — hundredths, because the classifier's candidate pattern only ever
 * matches a figure with two decimal places, and a currency the classifier cannot read is a currency
 * the circuit never saw. And `currency` is the ISO code packed big-endian as three ASCII bytes,
 * which is how `classify.nr` compares it.
 *
 * Nothing here computes an amount. Every value returned came out of a proof; a figure this service
 * derived and stored beside them would be indistinguishable to the digest and worth nothing.
 */

import { createHash } from "node:crypto"

import { decimal } from "../mailcore/classify.js"
import { fromFieldHex } from "../pay/fields.js"
import { assertCurrency } from "../store/exactDecimal.js"
import type { ProvenTotal } from "../store/PgInvoiceStore.js"
import type { ProofResponse } from "./proverClient.js"
import { ProveFailure } from "./proverClient.js"

/** bb writes a field as hex of whatever width it needs; the shared parser wants the padded form. */
function field(value: string, name: string): bigint {
  const hex = value.trim().toLowerCase().replace(/^0x/, "")
  if (!/^[0-9a-f]{1,64}$/.test(hex)) {
    throw new ProveFailure(`the proof's ${name} is not a field element`, false)
  }
  return fromFieldHex(`0x${hex.padStart(64, "0")}`)
}

/** Three ASCII bytes, big-endian, as `classify.nr` packs a currency code. */
function currencyOf(value: bigint): string {
  const bytes: number[] = []
  for (let v = value; v > 0n; v >>= 8n) bytes.unshift(Number(v & 0xffn))
  const code = String.fromCharCode(...bytes)
  try {
    return assertCurrency(code, "the proof's currency")
  } catch {
    throw new ProveFailure("the proof published no ISO currency", false)
  }
}

/**
 * The proof's identity, and where the digest points at it. Content-addressed over the proof and its
 * public inputs together, so the reference names one proof of one message and cannot be pointed at
 * another. The proof fields themselves never reach a table.
 */
export function proofReference(response: ProofResponse): string {
  const digest = createHash("sha256")
    .update(response.proof.join(""))
    .update(response.publicInputFields.join(""))
    .digest("hex")
  return `sha256:${digest}`
}

/** The payable total a proof binds, in both the circuit's units and the digest's. */
export function provenTotal(response: ProofResponse): ProvenTotal {
  const minor = field(response.publicInputs.amount ?? "", "amount")
  if (minor === 0n) throw new ProveFailure("the proof published a zero total", false)
  return {
    amountMinor: minor.toString(),
    value: decimal(minor),
    currency: currencyOf(field(response.publicInputs.currency ?? "", "currency")),
    proofRef: proofReference(response),
  }
}
