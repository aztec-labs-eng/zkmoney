/**
 * payMethodInput — what a requester types for one way to get paid, checked and turned into the
 * method the pay-details record stores. A typo here is money sent to the wrong account, so each
 * account number is checked the way its bank or network checks it where there is such a check.
 */
import { getAddress, isAddress } from "viem"
import {
  PAY_FIELD_MAX,
  type AppKind,
  type CryptoNetwork,
  type PayDetails,
  type PayMethod,
} from "./payDetailsCodec"

export type PayMethodInput =
  | { kind: "iban"; name: string; iban: string; bic: string }
  | { kind: "usBank"; name: string; routing: string; account: string }
  | { kind: "bank"; name: string; country: string; details: string }
  | { kind: AppKind; handle: string }
  | { kind: "crypto"; network: CryptoNetwork; address: string }
  | { kind: "other"; label: string; details: string }

export type PayMethodField = keyof typeof PAY_FIELD_MAX

/** Why a field is refused: left empty, longer than the record takes, or not a valid value. */
export type PayFieldProblem = "required" | "tooLong" | "invalid"

export type PayMethodParse =
  | { method: PayMethod }
  | { problems: Partial<Record<PayMethodField, PayFieldProblem>> }

/** Method ids run 1–255 and are never given twice. */
const MAX_METHOD_ID = 255

/** The id the account's next new method takes; undefined once every id is spent. */
export function nextPayMethodId(
  details: Pick<PayDetails, "lastId"> | undefined,
): number | undefined {
  const next = (details?.lastId ?? 0) + 1
  return next <= MAX_METHOD_ID ? next : undefined
}

const compact = (value: string) => value.replace(/\s+/g, "").toUpperCase()

/** ISO 13616: the IBAN with its first four characters moved to the end, read as a number, is 1 mod 97. */
function ibanValid(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (c) =>
    String(c.charCodeAt(0) - 55),
  )
  let rest = 0
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97
  return rest === 1
}

/** ISO 9362: bank, country, location and an optional branch. */
const bicValid = (bic: string) => /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)

/** An ABA routing number's weighted digit sum (3, 7, 1) is a multiple of 10. */
function routingValid(routing: string): boolean {
  if (!/^\d{9}$/.test(routing)) return false
  const weights = [3, 7, 1, 3, 7, 1, 3, 7, 1]
  return [...routing].reduce((sum, d, i) => sum + Number(d) * weights[i]!, 0) % 10 === 0
}

const BASE58 = "[1-9A-HJ-NP-Za-km-z]"

const ADDRESS_FORMATS: Record<Exclude<CryptoNetwork, "evm">, RegExp> = {
  // A legacy or script address, or a SegWit / Taproot one.
  bitcoin: new RegExp(`^([13]${BASE58}{25,34}|bc1[02-9ac-hj-np-z]{11,71})$`),
  solana: new RegExp(`^${BASE58}{32,44}$`),
}

function cryptoAddress(network: CryptoNetwork, address: string): string | undefined {
  if (network === "evm") return isAddress(address) ? getAddress(address) : undefined
  const typed = network === "bitcoin" && /^bc1/i.test(address) ? address.toLowerCase() : address
  return ADDRESS_FORMATS[network].test(typed) ? typed : undefined
}

/** A handle as its app shows it, with no spaces inside; PayPal also takes an email or paypal.me link. */
function handleValid(kind: AppKind, handle: string): boolean {
  if (/\s/.test(handle)) return false
  if (kind === "paypal") return /^[^@]+@[^@]+\.[^@]+$/.test(handle) || /^@?[\w./:-]+$/.test(handle)
  return /^@?[\w.-]+$/.test(handle)
}

/**
 * Checks `input` and returns the method to store under `id`, or each field's problem. Text is
 * trimmed; IBAN, BIC and country are upper-cased and an IBAN loses its spaces.
 */
export function parsePayMethod(id: number, input: PayMethodInput): PayMethodParse {
  const problems: Partial<Record<PayMethodField, PayFieldProblem>> = {}
  const text = (field: PayMethodField, raw: string, valid?: (value: string) => boolean) => {
    const value = raw.trim()
    if (!value) problems[field] = "required"
    else if (value.length > PAY_FIELD_MAX[field]) problems[field] = "tooLong"
    else if (valid && !valid(value)) problems[field] = "invalid"
    return value
  }
  const method = ((): PayMethod => {
    switch (input.kind) {
      case "iban": {
        const name = text("name", input.name)
        const iban = text("iban", compact(input.iban), ibanValid)
        const bic = compact(input.bic)
        if (!bic) return { id, kind: "iban", name, iban }
        return { id, kind: "iban", name, iban, bic: text("bic", bic, bicValid) }
      }
      case "usBank":
        return {
          id,
          kind: "usBank",
          name: text("name", input.name),
          routing: text("routing", input.routing.replace(/\s+/g, ""), routingValid),
          account: text("account", input.account.replace(/\s+/g, ""), (a) => /^\d{4,17}$/.test(a)),
        }
      case "bank":
        return {
          id,
          kind: "bank",
          name: text("name", input.name),
          country: text("country", input.country.toUpperCase(), (c) => /^[A-Z]{2}$/.test(c)),
          details: text("details", input.details),
        }
      case "revolut":
      case "venmo":
      case "paypal": {
        const { kind } = input
        return { id, kind, handle: text("handle", input.handle, (h) => handleValid(kind, h)) }
      }
      case "crypto": {
        const typed = text("address", input.address)
        const address = typed && cryptoAddress(input.network, typed)
        if (typed && !problems.address && !address) problems.address = "invalid"
        return { id, kind: "crypto", network: input.network, address: address || typed }
      }
      case "other":
        return {
          id,
          kind: "other",
          label: text("label", input.label),
          details: text("details", input.details),
        }
    }
  })()
  return Object.keys(problems).length > 0 ? { problems } : { method }
}
