/**
 * Proving that paying address `0xa` pays IBAN `X`.
 *
 * The escrow releases to an address. Nothing on chain knows that address is a payout provider's
 * deposit address for one particular bank account, so without this the last hop is unproven: an
 * escrow that correctly settles the invoiced total to the wrong address pays the wrong supplier.
 *
 * Two signatures close it, and both are RSA-SHA256 over bytes, which is the primitive the invoice
 * proof already verifies:
 *
 * 1. **The invoice**, DKIM-signed by the supplier's domain, says "pay IBAN X". The invoice circuit
 *    exposes `iban_hash` beside the amount it already proves.
 * 2. **The webhook**, signed by Bridge over `"{timestamp}.{body}"`, says "transfer T has deposit
 *    address 0xa and carries reference R". We choose R at create time as
 *    `H("eip/payout", intent_id, iban_hash)`, so Bridge signs our own binding back to us.
 *
 * A circuit recomputes R from `intent_id` and `iban_hash`, finds it in the signed body next to
 * `0xa`, and exposes both. The escrow then requires the invoice proof's `iban_hash` to equal the
 * payout proof's, and pins its recipient to `0xa`. Chain closed: the domain that billed named the
 * account, and the provider signed which address feeds it.
 *
 * ## What this proves, and what it does not
 *
 * It proves the **instruction**: a transfer exists, addressed to that IBAN, and this is the address
 * that funds it. It does not prove **settlement** - that Bridge then does what it signed. No
 * circuit can prove that, because the euro leg happens in a banking system with no witness on
 * chain. The residual trust is Bridge honouring its own signed statement, and the recourse is that
 * the statement is signed: it is evidence, not a log line.
 *
 * `verifyAttestation` below is the circuit's constraint set, run in TypeScript on the witness. It
 * decides what is provable, never what is paid.
 */

import { createPublicKey } from "node:crypto"

import { INTENT_ID_MAX_LEN } from "./claim.js"
import { domainSeparator, packStringBound, poseidon2, toFieldHex, type FieldHex } from "./fields.js"
import { verifyWebhook } from "./payout.js"
import type { PayoutHints, UkAccount } from "./payoutDetails.js"

/** Bounds pinned to the circuit. Widening one changes every commitment under it. */
export const IBAN_MAX_LEN = 34
export const ADDRESS_MAX_LEN = 66

/** A UK destination as it is printed and filed: eight account digits, a hyphenated sort code. */
export const UK_ACCOUNT_LEN = 8
export const UK_SORT_LEN = 8

const SEP_IBAN = domainSeparator("eip/iban")
const SEP_PAYOUT = domainSeparator("eip/payout")
const SEP_ADDRESS = domainSeparator("eip/deposit")
const SEP_UK = domainSeparator("eip/uk")

/** What the invoice circuit exposes for the account printed on the invoice. */
export function ibanHash(iban: string): FieldHex {
  return toFieldHex(poseidon2([SEP_IBAN, ...packStringBound(iban, IBAN_MAX_LEN, "iban")]))
}

/**
 * The same, for a body that printed a UK pair instead.
 *
 * Its own tag, so a Faster Payments destination can never be read as an IBAN by a payout proof that
 * only knows how to attest one. Nothing settles one yet: the escrow finds no payout proof matching
 * this until a Faster Payments attestation exists, which leaves the invoice proven and the last hop
 * open rather than refusing to prove the invoice at all.
 *
 * The lengths are constants and carry no information. They are hashed in regardless, so that one
 * packing rule covers every string on this seam.
 */
export function ukAccountHash(account: UkAccount): FieldHex {
  return toFieldHex(
    poseidon2([
      SEP_UK,
      ...packStringBound(account.accountNumber, UK_ACCOUNT_LEN, "account number"),
      ...packStringBound(account.sortCode, UK_SORT_LEN, "sort code"),
    ]),
  )
}

/**
 * A destination as the commitment names it. One member per rail, so adding a rail is adding a
 * member here and a tag above rather than widening a string.
 */
export type PayoutDestination = { iban: string } | { ukAccount: UkAccount }

/** The one hash rule, whichever rail names the account. */
export function payoutDestinationHash(destination: PayoutDestination): FieldHex {
  return "iban" in destination ? ibanHash(destination.iban) : ukAccountHash(destination.ukAccount)
}

/**
 * What the invoice circuit publishes for a body that named a destination, or null for one that
 * named none. The IBAN wins when the body printed both, which is `completePayout`'s rule and the
 * rail's. `invoice_destination::finalize` is the same choice, in circuit.
 */
export function destinationHash(hints: PayoutHints): FieldHex | null {
  if (hints.iban) return payoutDestinationHash({ iban: hints.iban.value })
  if (hints.ukAccount) return payoutDestinationHash({ ukAccount: hints.ukAccount })
  return null
}

export function depositAddressHash(address: string): FieldHex {
  return toFieldHex(
    poseidon2([SEP_ADDRESS, ...packStringBound(address.toLowerCase(), ADDRESS_MAX_LEN, "address")]),
  )
}

/**
 * The reference the transfer is created with, and therefore the one Bridge signs back. Binding the
 * intent as well as the account is what stops a transfer created for one invoice from standing in
 * for another to the same supplier.
 *
 * The destination goes in as its own hash, so every rail commits the same way and a Faster Payments
 * pair can never collide with an IBAN: the two are separated a layer down, by their tags.
 */
export function payoutCommitment(intentId: string, destination: PayoutDestination): FieldHex {
  return toFieldHex(
    poseidon2([
      SEP_PAYOUT,
      ...packStringBound(intentId, INTENT_ID_MAX_LEN, "intent id"),
      BigInt(payoutDestinationHash(destination)),
    ]),
  )
}

/** The event as Bridge delivered it: the bytes, and the header it signed them under. */
export interface SignedWebhook {
  /** Exactly the bytes received. Re-serialising a parsed body changes what was signed. */
  rawBody: string
  /** `t=…,v0=…`. */
  signature: string
}

/** The Bridge event envelope, and the transfer it carries. */
export interface TransferEvent {
  event_id?: string
  event_category?: string
  event_type?: string
  event_object?: {
    id?: string
    state?: string
    client_reference_id?: string
    amount?: string
    source_deposit_instructions?: {
      to_address?: string
      amount?: string
      currency?: string
      payment_rail?: string
    }
    /** The payee's side; under a fixed output it carries the invoiced figure in its own currency. */
    destination?: {
      external_account_id?: string
      currency?: string
      payment_rail?: string
      amount?: string
    }
  }
}

export type AttestationRefusal =
  | "webhook signature did not verify"
  | "webhook is not a transfer event"
  | "webhook names another transfer"
  | "webhook carries no deposit address"
  | "webhook reference does not bind this invoice to this account"
  | "webhook is for another amount"
  | "webhook destination names no amount"
  | "webhook currency is not one the leaves read"
  | "webhook deposit instructions name no amount"
  | "webhook deposit instructions name no currency"
  | "webhook deposit instructions name no payment rail"
  | "webhook source amount is not a decimal"

/** `payoutAttest::SOURCE_PLACES`: the source amount is published in the funding token's base units. */
export const SOURCE_PLACES = 18

/** `amount::base_units`: a decimal at `SOURCE_PLACES`; a non-zero digit past the last is refused. */
function sourceUnits(decimal: string): bigint | null {
  const found = /^(\d+)(?:\.(\d+))?$/.exec(decimal)
  if (!found) return null
  const [, whole, fraction = ""] = found
  if (/[1-9]/.test(fraction.slice(SOURCE_PLACES))) return null
  return BigInt(whole! + fraction.padEnd(SOURCE_PLACES, "0").slice(0, SOURCE_PLACES))
}

/** `amount::lower_code`: lowercased and packed big-endian. */
export function packCode(code: string): bigint {
  return BigInt(`0x${Buffer.from(code.toLowerCase(), "ascii").toString("hex")}`)
}

/** ISO-4217 codes packed big-endian, as the invoice leaves publish a figure's currency. */
const CURRENCY_CODES: Record<string, bigint> = { GBP: 0x474250n, USD: 0x555344n, EUR: 0x455552n }

/** `amount::minor_units`: two places; a non-zero digit past the second is not a minor unit. */
function minorUnits(decimal: string): bigint | null {
  const found = /^(\d+)(?:\.(\d+))?$/.exec(decimal)
  if (!found) return null
  const [, whole, fraction = ""] = found
  if (/[1-9]/.test(fraction.slice(2))) return null
  return BigInt(whole! + fraction.padEnd(2, "0").slice(0, 2))
}

/** `5.0` and `5.00` are one amount. */
function sameDecimal(a: string | undefined, b: string): boolean {
  if (a === undefined) return false
  const [ai, af = ""] = a.split(".")
  const [bi, bf = ""] = b.split(".")
  if (!/^\d+$/.test(ai!) || !/^\d+$/.test(bi!)) return false
  const width = Math.max(af.length, bf.length)
  return BigInt(ai! + af.padEnd(width, "0")) === BigInt(bi! + bf.padEnd(width, "0"))
}

export class AttestationRefused extends Error {
  constructor(readonly refusal: AttestationRefusal, readonly detail?: string) {
    super(detail ? `${refusal}: ${detail}` : refusal)
    this.name = "AttestationRefused"
  }
}

/**
 * The payout circuit's public inputs, in proof order. This layout is the contract between the
 * circuit and the escrow, so it is declared once, here, and read by both.
 */
export interface PayoutPublicInputs {
  /** Which signing key the webhook verified under. The registry decides which keys a tier admits. */
  bridgeKeyHash: FieldHex
  /** Equal to the invoice proof's, which is what ties the two halves together. */
  ibanHash: FieldHex
  /** The escrow pins its recipient to this. */
  depositAddress: string
  depositAddressHash: FieldHex
  /** Recomputed in circuit from the intent and the IBAN, then found in the signed bytes. */
  commitment: FieldHex
  /** What the payee receives, off the signed `destination`: minor units at two places. */
  destinationMinor: FieldHex
  /** Its ISO-4217 code packed big-endian, the way the invoice leaves publish a figure's. */
  destinationCurrency: FieldHex
  /** What to send, off `source_deposit_instructions`: base units at `SOURCE_PLACES`. */
  sourceAmount: FieldHex
  /** Its currency and rail, lowercased and packed big-endian. */
  sourceCurrency: FieldHex
  sourceRail: FieldHex
}

export interface Attestation {
  transferId: string
  state: string
  publicInputs: PayoutPublicInputs
  /** Carried so a reader can recheck the whole thing without the original delivery. */
  signed: SignedWebhook
}

export interface AttestationInput {
  webhook: SignedWebhook
  /** PEM Bridge signs with. Registered, not supplied per request. */
  bridgePublicKey: string
  intentId: string
  /** The account the invoice named, in the shape its rail takes. */
  destination: PayoutDestination
  /** The transfer this attestation is expected to be about. */
  transferId: string
  /** The invoiced total, as the transfer was created for. */
  amount: string
  nowSeconds: number
}

/** zkemail's 2048-bit key shape: 18 limbs of 120 bits, little-endian. */
const KEY_LIMBS_2048 = 18
const LIMB_BITS = 120n
const MODULUS_BITS = 2048n

/** noir-bignum v0.10.0's `BARRETT_REDUCTION_OVERFLOW_BITS`. A stale term is unsatisfiable, not wrong. */
const BARRETT_OVERFLOW_BITS = 6n

/** `payoutAttest::webhook::BRIDGE_KEY_SEPARATOR`. */
const SEP_BRIDGE_KEY = domainSeparator("bridge/key")

/** The limbs the circuit verifies under, low first. */
function keyLimbs(value: bigint): bigint[] {
  const mask = (1n << LIMB_BITS) - 1n
  if (value >> (LIMB_BITS * BigInt(KEY_LIMBS_2048)) !== 0n) {
    throw new RangeError(`key exceeds ${KEY_LIMBS_2048} limbs of ${LIMB_BITS} bits`)
  }
  return Array.from({ length: KEY_LIMBS_2048 }, (_, i) => (value >> (LIMB_BITS * BigInt(i))) & mask)
}

const barrettReduction = (modulus: bigint): bigint =>
  (1n << (2n * MODULUS_BITS + BARRETT_OVERFLOW_BITS)) / modulus

/**
 * `payoutAttest::webhook::bridge_key_hash`: the public name of a Bridge signing key, over the same
 * limbs the circuit verifies under.
 *
 * Derivable from the published key on both sides, which is the property an invoice escrow's terms
 * need: the payer commits this value into the address it funds, computed from the key it holds,
 * rather than reading it back out of the proof it is about to accept. A rotated key is a different
 * name, so it is a different escrow and a separate admission at ROLE_PAYOUT.
 */
export function bridgeKeyHash(pem: string): FieldHex {
  const jwk = createPublicKey(pem).export({ format: "jwk" }) as { kty?: string; n?: string }
  if (jwk.kty !== "RSA" || !jwk.n) throw new Error("the Bridge webhook key is not an RSA public key")
  const modulus = BigInt(`0x${Buffer.from(jwk.n, "base64url").toString("hex")}`)
  if (modulus >> MODULUS_BITS !== 0n || modulus >> (MODULUS_BITS - 1n) === 0n) {
    throw new Error("the payout circuit binds 2048-bit RSA keys only")
  }
  return toFieldHex(
    poseidon2([SEP_BRIDGE_KEY, ...keyLimbs(modulus), ...keyLimbs(barrettReduction(modulus))]),
  )
}

/**
 * The constraint set, on the witness. Every check here is one the circuit performs over the same
 * signed bytes; nothing is read from anywhere but the body Bridge signed.
 */
export function verifyAttestation(input: AttestationInput): Attestation {
  if (
    !verifyWebhook({
      rawBody: input.webhook.rawBody,
      header: input.webhook.signature,
      publicKey: input.bridgePublicKey,
      nowSeconds: input.nowSeconds,
    })
  ) {
    throw new AttestationRefused("webhook signature did not verify")
  }

  let event: TransferEvent
  try {
    event = JSON.parse(input.webhook.rawBody) as TransferEvent
  } catch {
    throw new AttestationRefused("webhook is not a transfer event", "unparseable body")
  }

  const transfer = event.event_object
  if (event.event_category !== "transfer" || !transfer) {
    throw new AttestationRefused("webhook is not a transfer event", event.event_category)
  }
  if (transfer.id !== input.transferId) {
    throw new AttestationRefused("webhook names another transfer", transfer.id)
  }

  const expected = payoutCommitment(input.intentId, input.destination)
  if (transfer.client_reference_id !== expected) {
    throw new AttestationRefused(
      "webhook reference does not bind this invoice to this account",
      transfer.client_reference_id,
    )
  }

  const deposit = transfer.source_deposit_instructions ?? {}
  if (!deposit.to_address) throw new AttestationRefused("webhook carries no deposit address")
  // The invoiced figure is the destination's, and the circuit reads it there and nowhere else: a
  // transfer that names none on the payee's side cannot be proven to pay the invoice.
  const paid = transfer.destination?.amount
  if (paid === undefined) throw new AttestationRefused("webhook destination names no amount")
  if (!sameDecimal(paid, input.amount)) {
    throw new AttestationRefused("webhook is for another amount", paid)
  }
  const destinationMinor = minorUnits(paid)
  if (destinationMinor === null) throw new AttestationRefused("webhook is for another amount", paid)
  const currency = CURRENCY_CODES[(transfer.destination?.currency ?? "").toUpperCase()]
  if (currency === undefined) {
    throw new AttestationRefused(
      "webhook currency is not one the leaves read",
      transfer.destination?.currency,
    )
  }
  if (deposit.amount === undefined) throw new AttestationRefused("webhook deposit instructions name no amount")
  if (!deposit.currency) throw new AttestationRefused("webhook deposit instructions name no currency")
  if (!deposit.payment_rail) {
    throw new AttestationRefused("webhook deposit instructions name no payment rail")
  }
  const sourceAmount = sourceUnits(deposit.amount)
  if (sourceAmount === null) {
    throw new AttestationRefused("webhook source amount is not a decimal", deposit.amount)
  }

  return {
    transferId: transfer.id,
    state: transfer.state ?? "unknown",
    signed: input.webhook,
    publicInputs: {
      bridgeKeyHash: bridgeKeyHash(input.bridgePublicKey),
      ibanHash: payoutDestinationHash(input.destination),
      depositAddress: deposit.to_address,
      depositAddressHash: depositAddressHash(deposit.to_address),
      commitment: expected,
      destinationMinor: toFieldHex(destinationMinor),
      destinationCurrency: toFieldHex(currency),
      sourceAmount: toFieldHex(sourceAmount),
      sourceCurrency: toFieldHex(packCode(deposit.currency)),
      sourceRail: toFieldHex(packCode(deposit.payment_rail)),
    },
  }
}
