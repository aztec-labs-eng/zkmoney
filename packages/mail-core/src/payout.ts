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

/**
 * SEPA, which is the rail. A country outside it is not payable by this route in any case.
 *
 * Alpha-3 is the form a payout provider files an account under. The length is what ends a number:
 * an IBAN written into a line of prose has no delimiter after it, and taking the longest run whose
 * check digits happen to hold sends money to an account one letter longer than the one printed.
 */
const COUNTRIES: Record<string, { alpha3: string; length: number }> = {
  AT: { alpha3: "AUT", length: 20 },
  BE: { alpha3: "BEL", length: 16 },
  BG: { alpha3: "BGR", length: 22 },
  CH: { alpha3: "CHE", length: 21 },
  CY: { alpha3: "CYP", length: 28 },
  CZ: { alpha3: "CZE", length: 24 },
  DE: { alpha3: "DEU", length: 22 },
  DK: { alpha3: "DNK", length: 18 },
  EE: { alpha3: "EST", length: 20 },
  ES: { alpha3: "ESP", length: 24 },
  FI: { alpha3: "FIN", length: 18 },
  FR: { alpha3: "FRA", length: 27 },
  GB: { alpha3: "GBR", length: 22 },
  GR: { alpha3: "GRC", length: 27 },
  HR: { alpha3: "HRV", length: 21 },
  HU: { alpha3: "HUN", length: 28 },
  IE: { alpha3: "IRL", length: 22 },
  IS: { alpha3: "ISL", length: 26 },
  IT: { alpha3: "ITA", length: 27 },
  LI: { alpha3: "LIE", length: 21 },
  LT: { alpha3: "LTU", length: 20 },
  LU: { alpha3: "LUX", length: 20 },
  LV: { alpha3: "LVA", length: 21 },
  MC: { alpha3: "MCO", length: 27 },
  MT: { alpha3: "MLT", length: 31 },
  NL: { alpha3: "NLD", length: 18 },
  NO: { alpha3: "NOR", length: 15 },
  PL: { alpha3: "POL", length: 28 },
  PT: { alpha3: "PRT", length: 25 },
  RO: { alpha3: "ROU", length: 24 },
  SE: { alpha3: "SWE", length: 24 },
  SI: { alpha3: "SVN", length: 19 },
  SK: { alpha3: "SVK", length: 24 },
  SM: { alpha3: "SMR", length: 27 },
  VA: { alpha3: "VAT", length: 22 },
}

export interface Iban {
  /** Electronic format, which is what a payout API takes. */
  value: string
  /** ISO 3166-1 alpha-2, from the number itself. */
  country: string
  /** The same country as alpha-3, which is the form Bridge's account objects use. */
  countryAlpha3: string
}

/**
 * A UK domestic destination. What a British invoice prints instead of an IBAN, and what Faster
 * Payments takes: most UK suppliers never print an IBAN at all, so refusing to read this pair means
 * refusing the ordinary case.
 */
export interface UkAccount {
  /** Eight digits. Six- and seven-digit numbers are padded the way the banks do. */
  accountNumber: string
  /** Six digits, hyphenated the way it is printed and checked. */
  sortCode: string
}

/** The registered address of the account, in the field names a payout provider files it under. */
export interface PayoutAddress {
  streetLine1: string
  streetLine2?: string
  city: string
  state?: string
  /** Absent where the invoice prints none; a provider takes it as optional outside the US. */
  postalCode?: string
  /** ISO 3166-1 alpha-3. */
  country: string
}

/** Where a payout goes, who it is addressed to, and where they are. Everything a provider files. */
export interface PayoutDetails {
  /** Exactly one of these. Which one it is decides the rail, and the rail decides the currency. */
  iban?: Iban
  ukAccount?: UkAccount
  /** The account holder. A provider verifies the real owner against this, so a wrong one refuses. */
  accountName: string
  /** A company, or a person a provider files by first and last name. Business unless a reader said. */
  accountOwnerType: "business" | "individual"
  bankName?: string
  bic?: string
  address: PayoutAddress
}

/**
 * What a signed body offered. The IBAN is the part that had to be there; the rest is filled from
 * the payer's own supplier record, which is where an AP department already keeps it.
 */
export interface PayoutHints {
  /** Present when the body named one. A UK invoice usually names the pair below instead. */
  iban?: Iban
  ukAccount?: UkAccount
  accountName?: string
  accountOwnerType?: "business" | "individual"
  /** The bank the account is held at, as the block names it. */
  bankName?: string
  /** The account's BIC, where the block prints one. */
  bic?: string
  address?: Partial<PayoutAddress>
}

/** The supplier record a payer keeps, used only for fields an invoice did not carry. */
export interface PayoutFallback {
  accountName?: string
  address?: Partial<PayoutAddress>
}

/**
 * The hints plus whatever the supplier record fills in. The destination is never taken from the
 * fallback: it comes from the signed invoice or the payout does not happen.
 *
 * When a body prints both, the invoice's currency picks the rail: a GBP invoice pays the UK pair
 * over Faster Payments, since SEPA carries no pounds, and anything else pays the IBAN. With no
 * currency the IBAN wins, which is the reduction `invoice_destination::finalize` makes in circuit.
 * A body that named neither is not payable.
 */
/** The account the invoice's currency can reach, where a body printed more than one. */
export function preferredDestination(
  hints: Pick<PayoutHints, "iban" | "ukAccount">,
  currency?: string,
): { iban: Iban } | { ukAccount: UkAccount } | null {
  const pair = hints.ukAccount ? { ukAccount: hints.ukAccount } : null
  const iban = hints.iban ? { iban: hints.iban } : null
  return currency?.toUpperCase() === "GBP" ? pair ?? iban : iban ?? pair
}

export function completePayout(
  hints: PayoutHints,
  fallback: PayoutFallback = {},
  currency?: string,
): PayoutDetails | null {
  const accountName = hints.accountName ?? fallback.accountName
  const address = { ...fallback.address, ...hints.address }
  const destination = preferredDestination(hints, currency)
  if (!destination || !accountName || !address.streetLine1 || !address.city) {
    return null
  }
  return {
    ...destination,
    accountName,
    accountOwnerType: hints.accountOwnerType ?? "business",
    ...(hints.bankName ? { bankName: hints.bankName } : {}),
    ...(hints.bic ? { bic: hints.bic } : {}),
    address: {
      streetLine1: address.streetLine1,
      ...(address.streetLine2 ? { streetLine2: address.streetLine2 } : {}),
      city: address.city,
      ...(address.state ? { state: address.state } : {}),
      ...(address.postalCode ? { postalCode: address.postalCode } : {}),
      // An account is registered where its number belongs unless a record says otherwise. A UK pair
      // carries no country of its own, so only a record can say.
      country: address.country ?? hints.iban?.countryAlpha3 ?? "GBR",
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
  const country = COUNTRIES[value.slice(0, 2)]
  if (!country || value.length !== country.length) return null
  return { value, country: value.slice(0, 2), countryAlpha3: country.alpha3 }
}

/**
 * The IBAN at the start of a run that may carry trailing text, which is what a line like
 * `IBAN: DE89 3704 … BIC: NORDDEHH` gives up. The country's own length says where it ends, so the
 * words after it are never read as part of it.
 */
function ibanPrefix(raw: string): Iban | null {
  const packed = raw.replace(/[\s-]/g, "").toUpperCase()
  const country = COUNTRIES[packed.slice(0, 2)]
  return country ? parseIban(packed.slice(0, country.length)) : null
}

/** Groups of four, the way a human checks one against a bank statement. */
export function formatIban(iban: string): string {
  return iban.replace(/(.{4})(?=.)/g, "$1 ")
}

/** Colon or equals, which is how prose introduces a value. */
const COLON = "[ \\t]*[:=][ \\t]*"

/**
 * The same, or space alone.
 *
 * A remittance block on a PDF is a table with no punctuation in it: the label sits in one cell and
 * the value in the next, and flattening the page gives `Sort code 20-00-00`. Only labels anchored
 * to the head of their line take this, so prose that mentions an account number mid-sentence still
 * has to introduce one.
 */
const GAP = `(?:${COLON}|[ \\t]+)`

/** What a remittance table prints in front of a label, which is not part of the label. */
const QUALIFIER = "(?:bank|our|beneficiary|payee|company)[ \\t]+"

/** A labelled line, anywhere in the body. `>` allows for a quoted reply. */
function labelled(names: string, chars: string, max: number, separator = COLON): RegExp {
  return new RegExp(
    `^[ \\t>]*(?:${QUALIFIER})?(?:${names})${separator}([${chars}]{1,${max}})[ \\t]*$`,
    "gim",
  )
}

/**
 * A label and the value it introduces, at the head of a line or anywhere along one.
 *
 * An invoice prints its remittance block inside a table, and flattening that puts
 * "Please pay to IBAN: …" mid-line, so the label's position is not fixed. Mid-line the colon is
 * required, because "quoting your account number in the reference" introduces nothing.
 */
function atLabel(names: string, value: string): RegExp {
  return new RegExp(
    `(?:^[ \\t>]*(?:${QUALIFIER})?(?:${names})${GAP}|[^A-Za-z](?:${names})${COLON})(${value})`,
    "gim",
  )
}

/**
 * An IBAN as a PDF may wrap it: the value runs on to a second line when a group of it fell there.
 * The check digits refuse a line that was not the IBAN's, so the join costs nothing when wrong.
 */
const ACCOUNT_LABEL = atLabel(
  "iban|account(?:[ \\t]+number)?",
  "[A-Z0-9][A-Z0-9 \\t-]{13,48}(?:\\r?\\n[ \\t]*[A-Z0-9]{2,8}(?=[ \\t]*(?:\\r?\\n|$)))?",
)
/**
 * `IBAN` with no punctuation, mid-line or ending its line, then the value: a remittance row a PDF
 * flattens as `BIC DEUTDEMMXXX IBAN DE89 …`, or a label whose cell wrapped. Safe without the colon
 * because the value carries its own check digits.
 */
const IBAN_BARE = /(?<![A-Za-z])IBAN[ \t]*\r?\n?[ \t]*([A-Z]{2}\d{2}[A-Z0-9 \t-]{11,48})/g

/** Bridge's own bound and character class for a filed name or address line. */
const TEXT = "a-zA-Z0-9/\\-?:().,'+ "

/** A sort code as printed: `12-34-56`, `12 34 56` or bare. */
const SORT_CODE = atLabel("sort[ \\t]*code", "\\d{2}[ \\t-]?\\d{2}[ \\t-]?\\d{2}(?!\\d)")

/**
 * An account number under its own label.
 *
 * `account number` also opens `ACCOUNT_LABEL`, which is deliberate: the same words introduce an
 * IBAN on a European invoice and eight digits on a British one, and each parser rejects the other's
 * value rather than either label having to guess.
 */
const ACCOUNT_NUMBER = atLabel(
  "(?:account|acc(?:oun)?t?|a/c)[ \\t]*(?:number|no\\.?|#)?",
  "\\d{6,8}(?!\\d)",
)

/**
 * The one value a body offers for a label. A label answered twice with different values is a body
 * that says two things, so it says nothing.
 */
function only<T>(
  body: string,
  patterns: RegExp | RegExp[],
  parse: (raw: string) => T | null,
): T | null {
  const found = new Map<string, T>()
  for (const pattern of Array.isArray(patterns) ? patterns : [patterns]) {
    for (const [, candidate] of body.matchAll(pattern)) {
      const value = parse(candidate!)
      if (value !== null) found.set(JSON.stringify(value), value)
    }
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
  const known = Object.values(COUNTRIES)
  if (/^[A-Z]{3}$/.test(code)) return known.some((c) => c.alpha3 === code) ? code : null
  return COUNTRIES[code]?.alpha3 ?? null
}

/**
 * What a body offers. Null unless it names exactly one valid IBAN under a label — the field that
 * decides where money lands is never guessed at, and never merged in from elsewhere.
 */
export function payoutInBody(body: string): PayoutHints | null {
  const iban = only(body, [ACCOUNT_LABEL, IBAN_BARE], ibanPrefix)
  const ukAccount = ukAccountIn(body)
  // `Bank: Harbour Bank plc`, `Bankverbindung: Nordbank`. A label that goes on to name a field
  // ("Bank account number") names no bank.
  const bankName = only(
    body,
    labelled(
      "bank(?:[ \t]+name)?|bankverbindung|kreditinstitut|bank[ \t]+details?",
      TEXT,
      60,
      GAP + "(?!(?:account|iban|sort|code|details?|transfer|bic|swift|name)\\b)",
    ),
    text(2),
  )
  const bankLine = bankName ?? bankAbove(body)
  const bic = only(
    body,
    atLabel(
      "bic|swift(?:[ \t]*code)?|bic\\/swift|swift\\/bic",
      "[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?(?![A-Z0-9])",
    ),
    (raw) => raw.trim().toUpperCase(),
  )
  // The name is verified against the bank, so a misread refuses the payout rather than misdirecting
  // it. That is what lets it take a table cell where the routing fields would want punctuation.
  const accountName = only(
    body,
    labelled("account[ \t]+(?:name|holder)|beneficiary|payee[ \t]+name", TEXT, 35, GAP),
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

  // One destination is enough, and it has to be one of these two. Everything else on the block is
  // detail about an account, not the account.
  if (!iban && !ukAccount) return null
  const address = {
    ...(streetLine1 ? { streetLine1 } : {}),
    ...(streetLine2 ? { streetLine2 } : {}),
    ...(city ? { city } : {}),
    ...(state ? { state } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(country ? { country } : {}),
  }
  return {
    ...(iban ? { iban } : {}),
    ...(ukAccount ? { ukAccount } : {}),
    ...(accountName ? { accountName } : {}),
    ...(bankLine ? { bankName: bankLine } : {}),
    ...(bic ? { bic } : {}),
    ...(Object.keys(address).length ? { address } : {}),
  }
}

/** A word a bank's own name carries, in the languages the corpus prints. */
const BANK_WORD =
  /\b(?:bank|banque|banco|banca|sparkasse|volksbank|raiffeisen|kreditinstitut|building society|credit union|postbank)\b/i

/**
 * The bank named on its own line above the account, with no label: `Landesbank Berlin - Berliner
 * Sparkasse` over `IBAN: …`. The line has to carry a bank's word, and a line that is itself a label
 * or the holder's company is not it.
 */
function bankAbove(body: string): string | null {
  const lines = body.split(/\r?\n/)
  const at = lines.findIndex((line) => /^[ \t>]*(?:iban|bic|swift)\b/i.test(line))
  if (at < 0) return null
  for (let i = at - 1; i >= Math.max(0, at - 2); i--) {
    const line = lines[i]!.replace(/\s+/g, " ").trim()
    if (!line) continue
    if (/:/.test(line) || !BANK_WORD.test(line) || line.length > 60) return null
    return line
  }
  return null
}

/**
 * The account number and sort code a body names, or null.
 *
 * Both or neither: a sort code alone routes to a branch and an account number alone means nothing,
 * so half a destination is not a destination.
 */
function ukAccountIn(body: string): UkAccount | null {
  const sortCode = only(body, SORT_CODE, (raw) => {
    const digits = raw.replace(/[^\d]/g, "")
    return digits.length === 6
      ? `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`
      : null
  })
  const accountNumber = only(body, ACCOUNT_NUMBER, (raw) => {
    // Six and seven digit numbers are real; the banks pad them to eight, and so does everything
    // downstream, so padding here keeps one form on the wire.
    const digits = raw.replace(/[^\d]/g, "")
    return digits.length >= 6 && digits.length <= 8 ? digits.padStart(8, "0") : null
  })
  return sortCode && accountNumber ? { accountNumber, sortCode } : null
}
