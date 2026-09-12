/**
 * The circuits' names for the things an invoice escrow's terms commit to, mirrored in TypeScript.
 *
 * The terms carry hashes, not strings, so a payer handed a link can only be shown a domain and an
 * account if something recomputes those hashes from what it is shown. That is what this is for: the
 * wallet hashes the payee domain and the account it is about to display and holds them against the
 * terms it is about to fund, so a link that prints one supplier while paying another is refused
 * before anything is signed.
 *
 * Mirrored from `circuits/libs/dkim/src/lib.nr` (`payee_field`) and `circuits/payoutAttest`
 * (`iban_hash`, `uk_account_hash`, `payout_commitment`, `deposit_address_hash`). The bounds are the
 * circuits' own: widening one here without widening it there produces a hash no proof can open.
 */

import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"

/** Bytes one field carries under the Noir packing convention. */
const PACK_BYTES = 31

/** `invoice_dkim::DOMAIN_MAX_LEN`. */
export const DOMAIN_MAX_LEN = 64
/** `payoutAttest`'s bounds on an account, an intent and a deposit address. */
export const IBAN_MAX_LEN = 34
export const UK_ACCOUNT_LEN = 8
export const UK_SORT_LEN = 8
export const INTENT_ID_MAX_LEN = 64
export const ADDRESS_MAX_LEN = 66

/** `invoice_dkim::PAYEE_SEPARATOR`: "eip/payee" packed little-endian. */
const PAYEE_SEPARATOR = 0x65657961702f706965n

/** Little-endian, 31 bytes a field, over a field count fixed by `maxLen` rather than by the value. */
function packLe(bytes: readonly number[], maxLen: number): bigint[] {
  const fields: bigint[] = []
  for (let f = 0; f * PACK_BYTES < maxLen; f++) {
    let value = 0n
    let weight = 1n
    for (let k = 0; k < PACK_BYTES; k++) {
      const at = f * PACK_BYTES + k
      if (at < maxLen) value += BigInt(bytes[at] ?? 0) * weight
      weight *= 256n
    }
    fields.push(value)
  }
  return fields
}

const utf8 = (value: string): number[] => Array.from(new TextEncoder().encode(value))

function bounded(value: string, maxLen: number, label: string): bigint[] {
  const bytes = utf8(value)
  if (bytes.length > maxLen) throw new RangeError(`${label} is ${bytes.length} bytes, over ${maxLen}`)
  return [BigInt(bytes.length), ...packLe(bytes, maxLen)]
}

/** An ASCII tag as one field, first input to every hash here. */
const separator = (tag: string): bigint => packLe(utf8(tag), PACK_BYTES)[0]!

const SEP_IBAN = separator("eip/iban")
const SEP_UK = separator("eip/uk")
const SEP_PAYOUT = separator("eip/payout")
const SEP_DEPOSIT = separator("eip/deposit")

const hash = async (inputs: bigint[]): Promise<bigint> => (await poseidon2Hash(inputs)).toBigInt()

/** `invoice_dkim::is_domain_byte`: lowercase letters, digits, '-' and '.'. */
const isDomainByte = (c: number): boolean =>
  (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 46

/**
 * `invoice_dkim::payee_field`: what the escrow locks an invoice's From domain to, and what a leaf
 * publishes for a domain it found printed.
 */
export async function payeeDomainHash(domain: string): Promise<bigint> {
  const bytes = utf8(domain.toLowerCase())
  if (bytes.length === 0 || bytes.length > DOMAIN_MAX_LEN) {
    throw new RangeError(`domain is ${bytes.length} bytes; the circuit binds 1 to ${DOMAIN_MAX_LEN}`)
  }
  if (!bytes.every(isDomainByte)) throw new RangeError(`not a domain: ${domain}`)
  return hash([PAYEE_SEPARATOR, BigInt(bytes.length), ...packLe(bytes, DOMAIN_MAX_LEN)])
}

export type UkAccount = { accountNumber: string; sortCode: string }

/** The account an invoice names, in the shape its rail takes. */
export type PayoutDestination = { iban: string } | { ukAccount: UkAccount }

export const ibanHash = (iban: string): Promise<bigint> =>
  hash([SEP_IBAN, ...bounded(iban, IBAN_MAX_LEN, "iban")])

/** Its own tag, so a UK pair can never be read as an IBAN. */
export const ukAccountHash = (account: UkAccount): Promise<bigint> =>
  hash([
    SEP_UK,
    ...bounded(account.accountNumber, UK_ACCOUNT_LEN, "account number"),
    ...bounded(account.sortCode, UK_SORT_LEN, "sort code"),
  ])

/** The one hash rule, whichever rail names the account. `InvoiceTerms.ibanHash`. */
export const payoutDestinationHash = (destination: PayoutDestination): Promise<bigint> =>
  "iban" in destination ? ibanHash(destination.iban) : ukAccountHash(destination.ukAccount)

/**
 * `payoutAttest::hash::payout_commitment`: the reference Bridge signs back. Binding the intent as
 * well as the account is what stops a transfer created for one invoice standing in for another to
 * the same supplier.
 */
export const payoutCommitment = (intentId: string, accountHash: bigint): Promise<bigint> =>
  hash([SEP_PAYOUT, ...bounded(intentId, INTENT_ID_MAX_LEN, "intent id"), accountHash])

export const depositAddressHash = (address: string): Promise<bigint> =>
  hash([SEP_DEPOSIT, ...bounded(address.toLowerCase(), ADDRESS_MAX_LEN, "deposit address")])

/** ISO-4217 packed big-endian, as the invoice leaves and the payout circuit both write it. */
export const packCurrency = (code: string): bigint =>
  BigInt(`0x${Buffer.from(code.trim().toUpperCase(), "ascii").toString("hex")}`)

/**
 * The address `payoutAttest` published, read back out of its public inputs the way
 * `paylink_invoice::payout::deposit_address` reads it: `0x` and forty lowercase hex digits, packed
 * little-endian 31 bytes a field.
 */
export function depositAddressFromFields(length: bigint, words: readonly bigint[]): string {
  if (length !== 42n) throw new RangeError("the deposit address is not an Ethereum address")
  const bytes: number[] = []
  for (const word of words.slice(0, 2)) {
    let rest = word
    for (let i = 0; i < PACK_BYTES; i++) {
      bytes.push(Number(rest & 0xffn))
      rest >>= 8n
    }
  }
  const text = String.fromCharCode(...bytes.slice(0, 42))
  if (!/^0x[0-9a-f]{40}$/.test(text)) {
    throw new RangeError("the deposit address is not forty lowercase hex digits")
  }
  return text
}
