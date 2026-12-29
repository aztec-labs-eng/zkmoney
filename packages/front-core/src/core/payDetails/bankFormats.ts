/**
 * bankFormats — how a bank account is written in each country. A country with its own domestic
 * format gets dedicated fields, checked the way its banks check them where a check exists; a
 * country in the IBAN registry takes an IBAN; every other country takes the details as free text.
 * Czechia and Slovakia also take their local "prefix-number/bank" form, and the United Kingdom
 * takes a sort code and account number before an IBAN.
 */
import {
  composeIBAN,
  electronicFormatIBAN,
  getCountrySpecifications,
  isSEPACountry,
  isValidBIC,
  isValidIBAN,
} from "ibantools"

export type BankFormatId =
  | "iban"
  | "czLocal"
  | "gb"
  | "us"
  | "ca"
  | "au"
  | "in"
  | "mx"
  | "ar"
  | "jp"
  | "nz"
  | "sg"
  | "hk"
  | "za"
  | "ng"
  | "br"
  | "local"

export type BankFieldKey =
  | "iban"
  | "bic"
  | "account"
  | "bankCode"
  | "sortCode"
  | "routing"
  | "institution"
  | "transit"
  | "bsb"
  | "ifsc"
  | "clabe"
  | "cbu"
  | "branch"
  | "bankName"
  | "details"

export interface BankField {
  key: BankFieldKey
  /** Longest value the record takes, in characters, after normalizing. */
  max: number
  optional?: boolean
  /** What is stored for what was typed: trimmed, and spaces or dashes dropped where they carry nothing. */
  normalize(raw: string): string
  valid(value: string): boolean
}

export interface BankFormat {
  id: BankFormatId
  /** Its code in the pay-details record. Never reused. */
  code: number
  fields: readonly BankField[]
}

const digitsOnly = (raw: string) => raw.replace(/[\s-]/g, "")
const upper = (raw: string) => raw.replace(/\s+/g, "").toUpperCase()
const trimmed = (raw: string) => raw.trim().replace(/\s+/g, " ")
const digits =
  (min: number, max = min) =>
  (value: string) =>
    value.length >= min && value.length <= max && /^\d+$/.test(value)

/** The weighted digit sum of "value", each digit times its weight, the weights repeating. */
const weighted = (value: string, weights: readonly number[], each = (n: number) => n) =>
  [...value].reduce((sum, d, i) => sum + each(Number(d) * weights[i % weights.length]!), 0)

/** An ABA routing number's weighted digit sum (3, 7, 1) is a multiple of 10. */
const routingValid = (value: string) =>
  /^\d{9}$/.test(value) && weighted(value, [3, 7, 1]) % 10 === 0

/** A CLABE's 18th digit checks the first 17, weighted 3, 7, 1 and each product taken mod 10. */
function clabeValid(value: string): boolean {
  if (!/^\d{18}$/.test(value)) return false
  const sum = weighted(value.slice(0, 17), [3, 7, 1], (n) => n % 10)
  return (10 - (sum % 10)) % 10 === Number(value[17])
}

/** A CBU is two blocks, 8 and 14 digits, each closed by a check digit over the digits before it. */
function cbuValid(value: string): boolean {
  if (!/^\d{22}$/.test(value)) return false
  const check = (block: string, weights: number[]) =>
    (10 - (weighted(block.slice(0, -1), weights) % 10)) % 10 === Number(block.at(-1))
  return (
    check(value.slice(0, 8), [7, 1, 3, 9, 7, 1, 3]) &&
    check(value.slice(8), [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3])
  )
}

/**
 * A Czech or Slovak account: an optional prefix of up to 6 digits and a dash, then a number of 2 to
 * 10 digits. Each part, padded to its full length, has a weighted digit sum that is a multiple of 11.
 */
function czAccountValid(value: string): boolean {
  const match = /^(?:(\d{1,6})-)?(\d{2,10})$/.exec(value)
  if (!match) return false
  const [, prefix = "", number = ""] = match
  const mod11 = (part: string, weights: number[]) =>
    weighted(part.padStart(weights.length, "0"), weights) % 11 === 0
  return mod11(prefix, [10, 5, 8, 4, 2, 1]) && mod11(number, [6, 3, 7, 9, 10, 5, 8, 4, 2, 1])
}

const field = (
  key: BankFieldKey,
  max: number,
  valid: (value: string) => boolean,
  normalize: (raw: string) => string = digitsOnly,
): BankField => ({ key, max, valid, normalize })

const bankName = field("bankName", 40, (v) => v.length > 0, trimmed)

export const BANK_FORMATS: Readonly<Record<BankFormatId, BankFormat>> = {
  iban: {
    id: "iban",
    code: 1,
    fields: [
      field(
        "iban",
        34,
        (v) => isValidIBAN(v),
        (raw) => electronicFormatIBAN(raw) ?? upper(raw),
      ),
      { ...field("bic", 11, (v) => isValidBIC(v), upper), optional: true },
    ],
  },
  czLocal: {
    id: "czLocal",
    code: 2,
    fields: [
      field("account", 17, czAccountValid, (raw) => raw.replace(/\s+/g, "")),
      field("bankCode", 4, digits(4)),
    ],
  },
  gb: {
    id: "gb",
    code: 3,
    fields: [field("sortCode", 6, digits(6)), field("account", 8, digits(8))],
  },
  us: {
    id: "us",
    code: 4,
    fields: [field("routing", 9, routingValid), field("account", 17, digits(4, 17))],
  },
  ca: {
    id: "ca",
    code: 5,
    fields: [
      field("institution", 3, digits(3)),
      field("transit", 5, digits(5)),
      field("account", 12, digits(7, 12)),
    ],
  },
  au: {
    id: "au",
    code: 6,
    fields: [field("bsb", 6, digits(6)), field("account", 9, digits(5, 9))],
  },
  in: {
    id: "in",
    code: 7,
    fields: [
      field("ifsc", 11, (v) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v), upper),
      field("account", 18, digits(9, 18)),
    ],
  },
  mx: { id: "mx", code: 8, fields: [field("clabe", 18, clabeValid)] },
  ar: { id: "ar", code: 9, fields: [field("cbu", 22, cbuValid)] },
  jp: {
    id: "jp",
    code: 10,
    fields: [
      field("bankCode", 4, digits(4)),
      field("branch", 3, digits(3)),
      field("account", 7, digits(7)),
    ],
  },
  nz: { id: "nz", code: 11, fields: [field("account", 16, digits(15, 16))] },
  sg: { id: "sg", code: 12, fields: [bankName, field("account", 14, digits(7, 14))] },
  hk: {
    id: "hk",
    code: 13,
    fields: [field("bankCode", 3, digits(3)), field("account", 12, digits(6, 12))],
  },
  za: {
    id: "za",
    code: 14,
    fields: [bankName, field("branch", 6, digits(6)), field("account", 11, digits(7, 11))],
  },
  ng: { id: "ng", code: 15, fields: [bankName, field("account", 10, digits(10))] },
  br: {
    id: "br",
    code: 16,
    fields: [
      field("bankCode", 3, digits(3)),
      field("branch", 5, digits(4, 5)),
      field("account", 13, digits(4, 13)),
    ],
  },
  local: {
    id: "local",
    code: 17,
    fields: [
      field(
        "details",
        200,
        (v) => v.length > 0,
        (raw) => raw.trim(),
      ),
    ],
  },
}

/** The format a record's code names; undefined for one only a newer build knows. */
export const bankFormatByCode = (code: number): BankFormat | undefined =>
  Object.values(BANK_FORMATS).find((format) => format.code === code)

const DOMESTIC: Readonly<Record<string, readonly BankFormatId[]>> = {
  CZ: ["czLocal", "iban"],
  SK: ["czLocal", "iban"],
  GB: ["gb", "iban"],
  US: ["us"],
  CA: ["ca"],
  AU: ["au"],
  IN: ["in"],
  MX: ["mx"],
  AR: ["ar"],
  JP: ["jp"],
  NZ: ["nz"],
  SG: ["sg"],
  HK: ["hk"],
  ZA: ["za"],
  NG: ["ng"],
  BR: ["br"],
}

const SPECS = getCountrySpecifications()

/** Every ISO 3166 country code, A to Z. */
export const BANK_COUNTRIES: readonly string[] = Object.keys(SPECS).sort()

export const isBankCountry = (country: string): boolean => Object.hasOwn(SPECS, country)

/** How many characters an IBAN from `country` has; none outside the IBAN registry. */
export const ibanLength = (country: string): number | undefined =>
  (Object.hasOwn(SPECS, country) && SPECS[country]!.IBANRegistry && SPECS[country]!.chars) ||
  undefined

/** Whether banks in `country` take a SEPA payment, which is always in euros. */
export const isSepaCountry = (country: string): boolean => isSEPACountry(country)

/**
 * The IBAN a bank account takes: its own, or the one a Czech or Slovak account converts to, the
 * bank code then the prefix and the number, each padded with zeros. None for any other format.
 */
export function bankIban(account: {
  country: string
  format: BankFormatId
  fields: Partial<Record<BankFieldKey, string>>
}): string | undefined {
  const { country, format, fields } = account
  if (format === "iban") return fields.iban
  if (format !== "czLocal" || !fields.account || !fields.bankCode) return undefined
  const [, prefix = "", number = ""] = /^(?:(\d+)-)?(\d+)$/.exec(fields.account) ?? []
  const bban = fields.bankCode + prefix.padStart(6, "0") + number.padStart(10, "0")
  return composeIBAN({ countryCode: country, bban }) ?? undefined
}

/** The formats a bank account in "country" can take, the one its banks use first. */
export function bankFormatsFor(country: string): readonly BankFormatId[] {
  const domestic = DOMESTIC[country]
  if (domestic) return domestic
  return SPECS[country]?.IBANRegistry ? ["iban"] : ["local"]
}
