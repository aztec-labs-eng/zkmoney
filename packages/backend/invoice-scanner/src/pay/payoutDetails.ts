/**
 * Where a supplier wants to be paid, read out of an email body.
 *
 * Invoices carry their own remittance details — that is what the "please pay to" block on every
 * invoice is — and the invoice is already DKIM-signed by the supplier's domain. So the account
 * number is read from the invoice this service already holds, covered by the same signature that
 * proves the amount, and the supplier is asked for nothing.
 *
 * Only the IBAN has to be there. It is the field that decides where money lands, it is written
 * under a standard label, and its check digits make a misread self-detecting. The holder name and
 * the registered address are what a payout provider *files* the account under rather than what
 * routes it, so they can come from the payer's own supplier record when an invoice omits them —
 * and the name is verified against the bank regardless, which makes a wrong one a refusal instead
 * of a misdirected payment.
 *
 * Nothing is inferred. Every field is labelled on its own line, and a body that answers a label
 * twice with different values answers it not at all — a payout is not the place to take the first
 * of two readings.
 */

/** Electronic format: no spaces, upper case. Two letters, two check digits, then up to 30. */
const IBAN = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/

/** SEPA, which is the rail. A country outside it is not payable by this route in any case. */
const ALPHA3: Record<string, string> = {
  AT: "AUT",
  BE: "BEL",
  BG: "BGR",
  CH: "CHE",
  CY: "CYP",
  CZ: "CZE",
  DE: "DEU",
  DK: "DNK",
  EE: "EST",
  ES: "ESP",
  FI: "FIN",
  FR: "FRA",
  GB: "GBR",
  GR: "GRC",
  HR: "HRV",
  HU: "HUN",
  IE: "IRL",
  IS: "ISL",
  IT: "ITA",
  LI: "LIE",
  LT: "LTU",
  LU: "LUX",
  LV: "LVA",
  MC: "MCO",
  MT: "MLT",
  NL: "NLD",
  NO: "NOR",
  PL: "POL",
  PT: "PRT",
  RO: "ROU",
  SE: "SWE",
  SI: "SVN",
  SK: "SVK",
  SM: "SMR",
  VA: "VAT",
}

export interface Iban {
  /** Electronic format, which is what a payout API takes. */
  value: string
  /** ISO 3166-1 alpha-2, from the number itself. */
  country: string
  /** The same country as alpha-3, which is the form Bridge's account objects use. */
  countryAlpha3: string
}

/** The registered address of the account, in the field names a payout provider files it under. */
export interface PayoutAddress {
  streetLine1: string
  streetLine2?: string
  city: string
  state?: string
  postalCode: string
  /** ISO 3166-1 alpha-3. */
  country: string
}

/** Where a payout goes, who it is addressed to, and where they are. Everything a provider files. */
export interface PayoutDetails {
  iban: Iban
  /** The account holder. A provider verifies the real owner against this, so a wrong one refuses. */
  accountName: string
  address: PayoutAddress
}

/**
 * What a signed body offered. The IBAN is the part that had to be there; the rest is filled from
 * the payer's own supplier record, which is where an AP department already keeps it.
 */
export interface PayoutHints {
  iban: Iban
  accountName?: string
  address?: Partial<PayoutAddress>
}

/** The supplier record a payer keeps, used only for fields an invoice did not carry. */
export interface PayoutFallback {
  accountName?: string
  address?: Partial<PayoutAddress>
}

/**
 * The hints plus whatever the supplier record fills in. The IBAN is never taken from the fallback:
 * the destination comes from the signed invoice or the payout does not happen.
 */
export function completePayout(
  hints: PayoutHints,
  fallback: PayoutFallback = {},
): PayoutDetails | null {
  const accountName = hints.accountName ?? fallback.accountName
  const address = { ...fallback.address, ...hints.address }
  if (!accountName || !address.streetLine1 || !address.city || !address.postalCode) return null
  return {
    iban: hints.iban,
    accountName,
    address: {
      streetLine1: address.streetLine1,
      ...(address.streetLine2 ? { streetLine2: address.streetLine2 } : {}),
      city: address.city,
      ...(address.state ? { state: address.state } : {}),
      postalCode: address.postalCode,
      // An account is registered in the country its IBAN belongs to unless a record says otherwise.
      country: address.country ?? hints.iban.countryAlpha3,
    },
  }
}

/** ISO 13616 mod-97: move the first four characters to the end, letters to digits, remainder 1. */
function mod97(iban: string): number {
  const rearranged = iban.slice(4) + iban.slice(0, 4)
  let remainder = 0
  for (const ch of rearranged) {
    const value = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97
  }
  return remainder
}

/** Null rather than a throw: an unparseable IBAN is a body that carried none, not an error. */
export function parseIban(raw: string): Iban | null {
  const value = raw.replace(/[\s-]/g, "").toUpperCase()
  if (!IBAN.test(value) || mod97(value) !== 1) return null
  const countryAlpha3 = ALPHA3[value.slice(0, 2)]
  if (!countryAlpha3) return null
  return { value, country: value.slice(0, 2), countryAlpha3 }
}

/**
 * The IBAN at the start of a run that may carry trailing text, which is what a line like
 * `IBAN: IE04 MODR … BIC: MODRIE22` gives up. Lengths are country-specific, so the longest prefix
 * whose check digits hold is the number: a shorter one passing mod-97 by chance is a 1-in-97 event
 * that the longer match has already beaten.
 */
function ibanPrefix(raw: string): Iban | null {
  const packed = raw.replace(/[\s-]/g, "").toUpperCase()
  for (let length = Math.min(packed.length, 34); length >= 15; length--) {
    const found = parseIban(packed.slice(0, length))
    if (found) return found
  }
  return null
}

/** Groups of four, the way a human checks one against a bank statement. */
export function formatIban(iban: string): string {
  return iban.replace(/(.{4})(?=.)/g, "$1 ")
}

/** A labelled line, anywhere in the body. `>` allows for a quoted reply. */
function labelled(names: string, chars: string, max: number): RegExp {
  return new RegExp(`^[ \t>]*(?:${names})[ \t]*[:=][ \t]*([${chars}]{1,${max}})[ \t]*$`, "gim")
}

/**
 * The account label anywhere on a line, not only at its start. An invoice prints its remittance
 * block inside a table, and flattening that HTML puts "Please pay to IBAN: …" mid-line. The label
 * is still required - what is relaxed is where it sits, never whether it is there.
 */
const ACCOUNT_LABEL =
  /(?:^|[^A-Za-z])(?:iban|account(?:[ \t]+number)?)[ \t]*[:=][ \t]*([A-Z0-9][A-Z0-9 \t-]{13,48})/gim

/** Bridge's own bound and character class for a filed name or address line. */
const TEXT = "a-zA-Z0-9/\\-?:().,'+ "

/**
 * The one value a body offers for a label. A label answered twice with different values is a body
 * that says two things, so it says nothing.
 */
function only<T>(body: string, pattern: RegExp, parse: (raw: string) => T | null): T | null {
  const found = new Map<string, T>()
  for (const [, candidate] of body.matchAll(pattern)) {
    const value = parse(candidate)
    if (value !== null) found.set(JSON.stringify(value), value)
  }
  return found.size === 1 ? [...found.values()][0]! : null
}

const text =
  (min: number) =>
  (raw: string): string | null => {
    const value = raw.replace(/\s+/g, " ").trim()
    return value.length >= min ? value : null
  }

/** Alpha-3 as written, or the alpha-3 for an alpha-2, so a payee writing `IE` is not turned away. */
function parseCountry(raw: string): string | null {
  const code = raw.trim().toUpperCase()
  if (/^[A-Z]{3}$/.test(code)) return Object.values(ALPHA3).includes(code) ? code : null
  return ALPHA3[code] ?? null
}

/**
 * What a body offers. Null unless it names exactly one valid IBAN under a label — the field that
 * decides where money lands is never guessed at, and never merged in from elsewhere.
 */
export function payoutInBody(body: string): PayoutHints | null {
  const iban = only(body, ACCOUNT_LABEL, ibanPrefix)
  const accountName = only(
    body,
    labelled("account[ \t]+(?:name|holder)|beneficiary|payee[ \t]+name", TEXT, 35),
    text(3),
  )
  const streetLine1 = only(
    body,
    labelled("address(?:[ \t]+line[ \t]*1)?|street", TEXT, 35),
    text(4),
  )
  const streetLine2 = only(body, labelled("address[ \t]+line[ \t]*2", TEXT, 35), text(1))
  const city = only(body, labelled("city|town", TEXT, 35), text(1))
  const state = only(body, labelled("state|province|county|region", TEXT, 35), text(1))
  const postalCode = only(
    body,
    labelled("post(?:al)?[ \t]*code|postcode|zip(?:[ \t]*code)?", TEXT, 16),
    text(2),
  )
  const country = only(body, labelled("country", "a-zA-Z \t", 3), parseCountry)

  if (!iban) return null
  const address = {
    ...(streetLine1 ? { streetLine1 } : {}),
    ...(streetLine2 ? { streetLine2 } : {}),
    ...(city ? { city } : {}),
    ...(state ? { state } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(country ? { country } : {}),
  }
  return {
    iban,
    ...(accountName ? { accountName } : {}),
    ...(Object.keys(address).length ? { address } : {}),
  }
}
