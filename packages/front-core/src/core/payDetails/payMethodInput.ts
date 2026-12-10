/**
 * payMethodInput — what a requester types for one way to get paid, checked and turned into the
 * method the pay-details record stores. A typo here is money sent to the wrong account, so each
 * account number is checked the way its bank or network checks it where there is such a check.
 * Every check runs on the device: nothing typed leaves it before the record is published.
 */
import { getAddress, isAddress } from "viem"
import { BANK_FORMATS, bankFormatsFor, isBankCountry, type BankFieldKey } from "./bankFormats"
import { PAY_APPS } from "./payApps"
import {
  MAX_METHOD_ID,
  PAY_FIELD_MAX,
  type BankFields,
  type CryptoNetwork,
  type PayDetails,
  type PayMethod,
} from "./payDetailsCodec"

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A method as typed: every field is raw text. */
export type PayMethodInput = DistributiveOmit<PayMethod, "id">

export type PayMethodField = BankFieldKey | "country" | "name" | "handle" | "address" | "label"

/** Why a field is refused: left empty, longer than the record takes, or not a valid value. */
export type PayFieldProblem = "required" | "tooLong" | "invalid"

export type PayMethodProblems = Partial<Record<PayMethodField, PayFieldProblem>>

export type PayMethodParse = { method: PayMethod } | { problems: PayMethodProblems }

/** The id the account's next new method takes; undefined once every id is spent. */
export function nextPayMethodId(
  details: Pick<PayDetails, "lastId"> | undefined,
): number | undefined {
  const next = (details?.lastId ?? 0) + 1
  return next <= MAX_METHOD_ID ? next : undefined
}

const BASE58 = "[1-9A-HJ-NP-Za-km-z]"

const ADDRESS_FORMATS: Record<Exclude<CryptoNetwork, "evm">, RegExp> = {
  // A legacy or script address, or a SegWit / Taproot one.
  bitcoin: new RegExp("^([13]" + BASE58 + "{25,34}|bc1[02-9ac-hj-np-z]{11,71})$"),
  solana: new RegExp("^" + BASE58 + "{32,44}$"),
}

function cryptoAddress(network: CryptoNetwork, address: string): string | undefined {
  if (network === "evm") return isAddress(address) ? getAddress(address) : undefined
  const typed = network === "bitcoin" && /^bc1/i.test(address) ? address.toLowerCase() : address
  return ADDRESS_FORMATS[network].test(typed) ? typed : undefined
}

/**
 * Checks "input" and returns the method to store under "id", or each field's problem. Text is
 * trimmed, and each bank field is normalized the way its format stores it.
 */
export function parsePayMethod(id: number, input: PayMethodInput): PayMethodParse {
  const problems: PayMethodProblems = {}
  const text = (
    key: PayMethodField,
    raw: string,
    max: number,
    valid?: (value: string) => boolean,
  ) => {
    const value = raw.trim()
    if (!value) problems[key] = "required"
    else if (value.length > max) problems[key] = "tooLong"
    else if (valid && !valid(value)) problems[key] = "invalid"
    return value
  }
  const method = ((): PayMethod => {
    switch (input.kind) {
      case "bank": {
        const { country, format } = input
        if (!isBankCountry(country) || !bankFormatsFor(country).includes(format))
          problems.country = "invalid"
        const name = text("name", input.name, PAY_FIELD_MAX.name)
        const fields: BankFields = {}
        for (const field of BANK_FORMATS[format].fields) {
          const value = field.normalize(input.fields[field.key] ?? "")
          if (!value && field.optional) continue
          fields[field.key] = text(field.key, value, field.max, field.valid)
        }
        return { id, kind: "bank", country, name, format, fields }
      }
      case "app": {
        const { app } = input
        const handle = text("handle", input.handle, PAY_FIELD_MAX.handle, (h) =>
          PAY_APPS[app].valid(h),
        )
        return { id, kind: "app", app, handle }
      }
      case "crypto": {
        const typed = text("address", input.address, PAY_FIELD_MAX.address)
        const address = typed && !problems.address ? cryptoAddress(input.network, typed) : undefined
        if (typed && !problems.address && !address) problems.address = "invalid"
        return { id, kind: "crypto", network: input.network, address: address ?? typed }
      }
      case "other":
        return {
          id,
          kind: "other",
          label: text("label", input.label, PAY_FIELD_MAX.label),
          details: text("details", input.details, PAY_FIELD_MAX.details),
        }
    }
  })()
  return Object.keys(problems).length > 0 ? { problems } : { method }
}
