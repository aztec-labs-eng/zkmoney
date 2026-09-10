/**
 * Who the invoice says to pay, read off the document itself.
 *
 * The sending domain is who SIGNED the message, and that is what the escrow binds to. The payee is
 * who the document names, which is a different fact: a billing platform can sign for a supplier,
 * and a supplier's From display name is whatever their mail client put there. Both are shown, and
 * neither is presented as the other.
 *
 * A supplier names itself in two places a reader can find without layout: the line above its bank
 * block, where "Nordwind GmbH" sits over "IBAN: DE…", and the letterhead, which is the
 * first line of the document. The bank block wins because it is the name on the account.
 */

/**
 * Case matters: `as` and `co` are words, `AS` and `Co.` are companies. The two-letter forms are
 * only read after a capitalised word, so a heading in capitals is not a Norwegian company.
 */
const LEGAL_FORM =
  /\b(?:GmbH|GMBH|Ltd\.?|LTD\.?|Limited|LIMITED|LLP|LLC|Inc\.?|INC\.?|Corp\.?|CORP\.?|Co\.|PLC|plc|SARL|SAS|SpA|S\.?r\.?l\.?|B\.V\.|N\.V\.|ApS|A\/S|Pty\.?|Sp\.? z o\.?o\.?|s\.r\.o\.|d\.o\.o\.|e\.\s?V\.|OHG)(?=[\s,.]|$)|\b[A-Z][\w&'.-]+\s(?:AG|AS|AB|SA|KG|UG|BV|NV|Oy)(?=[\s,.]|$)/

/** Two to four capitalised words and nothing else: a person's name as a letterhead prints it. */
const PERSON = /^[A-Z][a-z'.-]+(?: [A-Z][a-z'.-]+){1,3}$/
/** A street line: a number among letters, which no heading and no total has. */
const STREET = /^(?=.*\d)(?=.*[A-Za-z]{3})[^:€$£]{6,80}$/

/** A heading that introduces the customer, whose name is not the payee's. */
const CUSTOMER_HEADING =
  /^(?:Payer|Bill(?:ed)? to|Invoice(?:d)? to|Sold to|Ship to|To|Customer|Client|Attention|Attn)\b:?\s*(.*)$/i

/** A line that introduces the account block: the label of its first field. */
const BANK_LINE =
  /^\s*(IBAN|BIC|SWIFT|Bank|Bankverbindung|Account(?: no\.?| number)?|Sort code|Kontonummer|BLZ|Routing)\b/i

/** Digits and separators with no letters, or a line that is a label with nothing after it. */
const NOT_A_NAME = /^[\s\d.,:/#-]*$|^[^:]{0,20}:\s*$/

/** Contact and registration lines, which end an address block rather than belong to it. */
const NOT_ADDRESS =
  /^(T|Tel|Telephone|Phone|Fax|Mobile|E-?mail|Web|www\.|https?:\/\/|VAT|Tax|CRN|Company (?:no|number)|Reg(?:istered|istration|\.)?)\b|@/i

/** A UK postcode ending a line, with whatever names the town before it. */
const UK_POSTCODE = /^(.*?)\s*\b([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b\s*$/
/** A continental line: an optional country letter, four or five digits, then the town. */
const EU_POSTCODE = /^(?:[A-Z]{1,2}[- ])?(\d{4,5})\s+([^\d]{2,60})$/

/** What a payout provider files an account under. Each line is held to Bridge's 35 characters. */
const LINE_MAX = 35

export interface PayeeAddress {
  streetLine1: string
  streetLine2?: string
  city: string
  /** Absent where the document prints none. */
  postalCode?: string
  /** ISO 3166-1 alpha-3 when the postal code's form says which country. */
  country?: string
}

export interface Payee {
  name: string
  /** Where the name sat: over the bank block, or as the letterhead. */
  at: "bank" | "letterhead"
  /** The lines under the name where it appears as a letterhead, when they read as an address. */
  address?: PayeeAddress
}

/** The payee named by document text, or null when no line reads as a company name. */
export function findPayee(text: string): Payee | null {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim())
  const named = (line: string) => line.length >= 3 && line.length <= 160 && !NOT_A_NAME.test(line)
  // The name ends at its legal form; a producer that draws a whole block on one line puts the
  // address after it.
  const company = (line: string): { name: string; rest: string } | null => {
    if (!named(line)) return null
    const form = LEGAL_FORM.exec(line)
    if (!form) return null
    let end = form.index + form[0].length
    // `Co. Ltd` and `GmbH & Co. KG`: the form runs on.
    for (;;) {
      const gap = line.slice(end).match(/^\s*(?:&\s*)?/)![0]
      const next = LEGAL_FORM.exec(line.slice(end + gap.length))
      if (!next || next.index !== 0) break
      end += gap.length + next[0].length
    }
    return { name: line.slice(0, end).trim(), rest: line.slice(end).replace(/^[\s,.]+/, "") }
  }
  // The customer's block: under its heading, and two lines on, since names wrap.
  const customer = (i: number) => {
    for (let k = Math.max(0, i - 3); k <= i; k++) {
      const heading = lines[k]!.match(CUSTOMER_HEADING)
      if (heading && (k < i || heading[1])) return true
    }
    return false
  }

  // The account block: the name on its own labelled line, else the company line just over it.
  let found: { name: string; at: Payee["at"]; rest: string } | null = null
  const bank = lines.findIndex((line) => BANK_LINE.test(line))
  if (bank >= 0) {
    const value = company(lines[bank]!.replace(/^[^:]*:\s*/, ""))
    if (value) found = { ...value, at: "bank" }
    for (let i = bank - 1; found === null && i >= Math.max(0, bank - 2); i--) {
      const over = company(lines[i]!)
      if (over) found = { ...over, at: "bank" }
    }
  }

  // The letterhead: the first company-shaped line that is not the customer's.
  for (let i = 0; found === null && i < lines.length; i++) {
    const head = company(lines[i]!)
    if (head && !customer(i)) found = { ...head, at: "letterhead" }
  }
  // A sole trader has no legal form: a person's name heading the document, with a street under it.
  for (let i = 0; found === null && i + 1 < lines.length; i++) {
    if (PERSON.test(lines[i]!) && STREET.test(lines[i + 1]!) && !customer(i)) {
      found = { name: lines[i]!, at: "letterhead", rest: "" }
    }
  }
  if (found === null) return null

  // The address sits under the name wherever it is printed as a heading, usually the letterhead,
  // or after it on the same line. A sole trader's name is the whole line.
  const { rest, ...payee } = found
  for (let i = 0; i < lines.length; i++) {
    const line =
      company(lines[i]!) ?? (lines[i] === payee.name ? { name: payee.name, rest: "" } : null)
    if (!line || line.name !== payee.name) continue
    const address = line.rest ? inlineAddress(line.rest) : addressAfter(lines, i)
    if (address) return { ...payee, address }
  }
  if (rest) {
    const address = inlineAddress(rest)
    if (address) return { ...payee, address }
  }
  return payee
}

/** UK: the town is the word before the postcode, the street everything before that. */
const UK_INLINE = /^(.+?)\s+([A-Za-z][A-Za-z.'-]+)\s+([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/
/** Continental: the street, then the code and the town. */
const EU_INLINE = /^(.+?),?\s+(\d{4,5})\s+([^\d,]{2,40}?)(?:,|$)/

/** A block drawn on one line: `20 Quay Street Bristol BS1 4DJ United Kingdom`. */
function inlineAddress(text: string): PayeeAddress | null {
  const line = (s: string) => s.slice(0, LINE_MAX).trim()
  const uk = text.match(UK_INLINE)
  if (uk) {
    return { streetLine1: line(uk[1]!), city: line(uk[2]!), postalCode: uk[3]!, country: "GBR" }
  }
  const eu = text.match(EU_INLINE)
  if (eu) return { streetLine1: line(eu[1]!), city: line(eu[3]!), postalCode: eu[2]! }
  return commaAddress(text)
}

/** A town after the last comma: words only, and not ending in a street word. */
const TOWN = /^[A-Za-z][A-Za-z .'-]{1,30}$/
const STREET_WORD =
  /\b(?:Road|Rd|Street|St|Lane|Ln|Avenue|Ave|Way|Drive|Dr|Close|Court|Place|Square|Row|Crescent|Terrace|Gardens|Strasse|Straße|Str|Weg|Platz|Allee|Gasse)\.?$/i

/**
 * `4 Wharf House, Quay Road, Bristol`: streets before the last comma, the town after it, and no
 * postal code printed anywhere.
 */
function commaAddress(text: string): PayeeAddress | null {
  const parts = text.split(",").map((p) => p.trim())
  if (parts.length < 2 || !/\d/.test(parts[0]!)) return null
  const city = parts[parts.length - 1]!
  if (!TOWN.test(city) || STREET_WORD.test(city)) return null
  const line = (s: string) => s.slice(0, LINE_MAX).trim()
  const streets = parts.slice(0, -1)
  return {
    streetLine1: line(streets[0]!),
    ...(streets[1] ? { streetLine2: line(streets.slice(1).join(", ")) } : {}),
    city: line(city),
  }
}

/** The lines after `at` as an address: streets, then the line that carries the postal code. */
function addressAfter(lines: string[], at: number): PayeeAddress | null {
  const block: string[] = []
  for (let i = at + 1; i < lines.length && block.length < 5; i++) {
    const line = lines[i]!
    if (!line || NOT_ADDRESS.test(line) || BANK_LINE.test(line)) break
    block.push(line)
  }
  for (let i = 1; i < block.length; i++) {
    const uk = block[i]!.match(UK_POSTCODE)
    const eu = uk ? null : block[i]!.match(EU_POSTCODE)
    if (!uk && !eu) continue
    const streets = block.slice(0, i)
    // A British letterhead often puts the town on its own line above the postcode.
    let city = uk ? uk[1]!.replace(/,\s*$/, "") : eu![2]!.trim()
    if (!city && streets.length > 1) city = streets.pop()!
    if (!city) return null
    const line = (s: string) => s.slice(0, LINE_MAX).trim()
    return {
      streetLine1: line(streets[0]!),
      ...(streets[1] ? { streetLine2: line(streets[1]) } : {}),
      city: line(city),
      postalCode: uk ? uk[2]! : eu![1]!,
      ...(uk ? { country: "GBR" } : {}),
    }
  }
  // No postcode in the block: the first line that reads as `street, town` is the address.
  for (const candidate of block) {
    const address = commaAddress(candidate)
    if (address) return address
  }
  return null
}
