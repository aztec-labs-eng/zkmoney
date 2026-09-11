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
  /\b(?:GmbH|GMBH|gGmbH|mbH|KGaA|GbR|e\.K\.|e\.Kfm\.|e\.U\.|Ltd\.?|LTD\.?|Limited|LIMITED|Ltda\.?|LLP|LLC|Inc\.?|INC\.?|Corp\.?|CORP\.?|Co\.(?:\s?(?:KGaA|KG|OHG))?|PLC|plc|SARL|SASU?|EURL|SNC|SCI|SpA|S\.p\.A\.|S\.?r\.?l\.?|S\.L\.(?:U\.)?|S\.A\.(?:S\.|U\.)?|B\.V\.|N\.V\.|VOF|ApS|A\/S|Pty\.?|Sp\.? z o\.?o\.?|s\.r\.o\.|d\.o\.o\.|EOOD|OÜ|Kft\.?|Zrt\.?|e\.\s?V\.|OHG)(?=[\s,.]|$)|\b[A-Z][a-z][\w&'.-]*\s(?:AG|AS|AB|SA|KG|UG|BV|NV|Oy)(?=[\s,.]|$)/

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
/** An Eircode ending a line: a routing key and a unique identifier. */
const IE_POSTCODE = /^(.*?)\s*\b([A-Z]\d{2}\s?[A-Z\d]{4})\s*$/
/** A US last line: the city, the state's two letters and the ZIP. */
const US_POSTCODE =
  /^([A-Za-z][A-Za-z .'-]*?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)(?:,?\s*(?:USA?|United States))?$/
/** A Dutch last line: four digits, two letters, the town. */
const NL_POSTCODE = /^(\d{4})\s?([A-Z]{2})\s+([^\d]{2,40})$/
/** A continental line: an optional country letter, four or five digits, then the town. */
const EU_POSTCODE = /^(?:[A-Z]{1,2}[- ])?(\d{4,5})\s+([^\d]{2,60})$/
/** Austrian and Swiss producers put the code and the town first: `A-1030 Wien, Rennweg 12`. */
const EU_TOWN_FIRST = /^(?:[A-Z]{1,2}-)?(\d{4,5})\s+([^\d,]{2,40}?),\s*(.{4,})$/
/**
 * Where a flattened two-column letterhead's second column begins, or a contact field a footer runs
 * on with. What follows is not part of the address line.
 */
const COLUMN_AFTER =
  /\s+(?:IBAN|BIC|Bic|SWIFT|Bank\b|Tel\.?|Telefon|Fax|Mobil|USt|UID|VAT|GLN|Steuer|HRB|Fil\.|Web|E-?Mail|www\.|@|INVOICE\b|Invoice (?:No|Number|Date)).*$/
/** A footer that draws the whole address on one line, its parts between dots, stars or bars. */
const FOOTER_SEP = /\s+[*·•|–—-]\s+|\s*·\s*/

/** What a payout provider files an account under. Each line is held to Bridge's 35 characters. */
const LINE_MAX = 35

export interface PayeeAddress {
  streetLine1: string
  streetLine2?: string
  city: string
  /** Two letters, where the country prints one. */
  state?: string
  /** Absent where the document prints none. */
  postalCode?: string
  /** ISO 3166-1 alpha-3 when the postal code's form says which country. */
  country?: string
}

export interface Payee {
  name: string
  /** Where the name sat: over the bank block, or as the letterhead. */
  at: "bank" | "letterhead"
  /** A company, by its legal form, or a sole trader named as a person. A provider files each differently. */
  kind: "business" | "individual"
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
  let found: { name: string; at: Payee["at"]; kind: Payee["kind"]; rest: string } | null = null
  const bank = lines.findIndex((line) => BANK_LINE.test(line))
  if (bank >= 0) {
    // The value is the holder under a holder's label; under `Bank:` it is the bank.
    const holder = lines[bank]!.match(
      /(?:account(?: name| holder)?|konto(?:inhaber|name)|beneficiary|payee|name)\s*[:=]\s*([^:]+?)(?=\s+\w[\w .]*:|$)/i,
    )
    const value = holder ? company(holder[1]!) : null
    if (value) found = { ...value, at: "bank", kind: "business" }
    for (let i = bank - 1; found === null && i >= Math.max(0, bank - 2); i--) {
      const over = company(lines[i]!)
      if (over) found = { ...over, at: "bank", kind: "business" }
    }
  }

  // The letterhead: the first company-shaped line that is not the customer's.
  for (let i = 0; found === null && i < lines.length; i++) {
    // A bank's own name sits on the account line; the letterhead is never there.
    if (BANK_LINE.test(lines[i]!) || /\bBank\s*[:=]/i.test(lines[i]!)) continue
    const head = company(lines[i]!)
    if (head && !customer(i)) found = { ...head, at: "letterhead", kind: "business" }
  }
  // A sole trader has no legal form: a person's name heading the document, with a street under it.
  for (let i = 0; found === null && i + 1 < lines.length; i++) {
    if (
      PERSON.test(lines[i]!) &&
      !STREET_WORD.test(lines[i]!) &&
      STREET.test(lines[i + 1]!) &&
      !customer(i)
    ) {
      found = { name: lines[i]!, at: "letterhead", kind: "individual", rest: "" }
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
    const address = (line.rest ? inlineAddress(line.rest) : null) ?? addressAfter(lines, i)
    if (address) return { ...payee, address }
  }
  if (rest) {
    const address = inlineAddress(rest)
    if (address) return { ...payee, address }
  }
  return payee
}

/** UK: the town is the word before the postcode, the street everything before that. */
const UK_INLINE = /^(.+?),?\s+([A-Za-z][A-Za-z.'-]+),?\s+([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/
/** Ireland: the town, which may carry a district number, then the Eircode. */
const IE_INLINE = /^(.+?),?\s+([A-Za-z][A-Za-z.'-]+(?: \d{1,2})?),?\s+([A-Z]\d{2}\s?[A-Z\d]{4})\b/
/** US: the city after the last comma, then the state and the ZIP. */
const US_INLINE = /^(.+?),\s*([A-Za-z][A-Za-z .'-]*?),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)\b/
/** Continental: the street, then the code and the town. */
const EU_INLINE = /^(.+?),?\s+(\d{4,5})\s+([^\d,]{2,40}?)(?:,|$)/

/** A block drawn on one line: `20 Quay Street Bristol BS1 4DJ United Kingdom`. */
function inlineAddress(text: string): PayeeAddress | null {
  const clean = text.replace(COLUMN_AFTER, "").replace(/^[\s*·•|–—]+|[\s*·•|–—]+$/g, "")
  if (FOOTER_SEP.test(clean)) return footerAddress(clean) ?? postcodeInline(clean)
  return postcodeInline(clean) ?? commaAddress(clean)
}

/** `Südstr. 12 * 38268 Lengede * Tel …`: the parts between the separators, read as a block. */
function footerAddress(text: string): PayeeAddress | null {
  const parts = text
    .split(FOOTER_SEP)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 2) return null
  const at = parts.findIndex((p, i) => i > 0 && lastLine(p) !== null)
  if (at < 1) return null
  const last = lastLine(parts[at]!)!
  const line = (s: string) => s.slice(0, LINE_MAX).trim()
  const streets = parts.slice(0, at)
  const city = last.city || streets.pop() || ""
  if (!city || !streets[0]) return null
  return {
    streetLine1: line(streets[0]),
    ...(streets[1] ? { streetLine2: line(streets[1]) } : {}),
    city: line(city),
    ...(last.state ? { state: last.state } : {}),
    postalCode: last.postalCode,
    ...(last.country ? { country: last.country } : {}),
  }
}

/** A one-line address that carries its postal code, which says which country's form it is in. */
function postcodeInline(text: string): PayeeAddress | null {
  const line = (s: string) => s.slice(0, LINE_MAX).trim()
  const comma = commaPostcode(text)
  if (comma) return comma
  const uk = text.match(UK_INLINE)
  if (uk) {
    return { streetLine1: line(uk[1]!), city: line(uk[2]!), postalCode: uk[3]!, country: "GBR" }
  }
  const ie = text.match(IE_INLINE)
  if (ie) {
    return { streetLine1: line(ie[1]!), city: line(ie[2]!), postalCode: ie[3]!, country: "IRL" }
  }
  const us = text.match(US_INLINE)
  if (us) {
    return {
      streetLine1: line(us[1]!),
      city: line(us[2]!),
      state: us[3]!,
      postalCode: us[4]!,
      country: "USA",
    }
  }
  const eu = text.match(EU_INLINE)
  if (eu) return { streetLine1: line(eu[1]!), city: line(eu[3]!), postalCode: eu[2]! }
  const townFirst = text.match(EU_TOWN_FIRST)
  if (townFirst) {
    return {
      streetLine1: line(townFirst[3]!),
      city: line(townFirst[2]!),
      postalCode: townFirst[1]!,
    }
  }
  return null
}

/**
 * `4 Wharf House, Quay Road, Bristol, BS1 4DJ`: the postal code closes the last part, the town is
 * the part before it unless the code's own line names it, and the parts before are the streets.
 * A producer may leave no space after a comma.
 */
function commaPostcode(text: string): PayeeAddress | null {
  const parts = text
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 2) return null
  const last = lastLine(parts[parts.length - 1]!)
  if (!last) return null
  const streets = parts.slice(0, -1)
  let city = last.city
  if (!city && streets.length > 1) city = streets.pop()!
  if (!city || !streets.some((s) => /\d/.test(s))) return null
  const line = (s: string) => s.slice(0, LINE_MAX).trim()
  return {
    streetLine1: line(streets[0]!),
    ...(streets[1] ? { streetLine2: line(streets.slice(1).join(", ")) } : {}),
    city: line(city),
    ...(last.state ? { state: last.state } : {}),
    postalCode: last.postalCode,
    ...(last.country ? { country: last.country } : {}),
  }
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

/** The line of a block that carries the postal code, and what it says beside it. */
function lastLine(
  text: string,
): { city: string; postalCode: string; state?: string; country?: string } | null {
  const uk = text.match(UK_POSTCODE)
  if (uk) return { city: uk[1]!.replace(/,\s*$/, ""), postalCode: uk[2]!, country: "GBR" }
  const ie = text.match(IE_POSTCODE)
  if (ie) return { city: ie[1]!.replace(/,\s*$/, ""), postalCode: ie[2]!, country: "IRL" }
  const us = text.match(US_POSTCODE)
  if (us) return { city: us[1]!, state: us[2]!, postalCode: us[3]!, country: "USA" }
  const nl = text.match(NL_POSTCODE)
  if (nl) return { city: nl[3]!.trim(), postalCode: `${nl[1]} ${nl[2]}`, country: "NLD" }
  const eu = text.match(EU_POSTCODE)
  if (eu) return { city: eu[2]!.trim(), postalCode: eu[1]! }
  return null
}

/** The lines after `at` as an address: streets, then the line that carries the postal code. */
function addressAfter(lines: string[], at: number): PayeeAddress | null {
  const block: string[] = []
  for (let i = at + 1; i < lines.length && block.length < 5; i++) {
    // A producer may leave a blank line under the name before the address.
    if (!lines[i] && block.length === 0 && i === at + 1) continue
    // The second column of a flattened letterhead is not part of the line.
    const line = lines[i]!.replace(COLUMN_AFTER, "").trim()
    if (!line || NOT_ADDRESS.test(line) || BANK_LINE.test(line)) break
    block.push(line)
  }
  // The whole address on the line under the name.
  const inline = block[0] ? postcodeInline(block[0]) ?? footerAddress(block[0]) : null
  if (inline) return inline
  for (let i = 1; i < block.length; i++) {
    const last = lastLine(block[i]!)
    if (!last) continue
    const streets = block.slice(0, i)
    // A British letterhead often puts the town on its own line above the postcode.
    let city = last.city
    // A British letterhead often puts the town on its own line above the postcode, and a county
    // under the town.
    let state = last.state
    if (!city && streets.length > 2 && /\d/.test(streets[0]!) && !/\d/.test(streets[1]!)) {
      city = streets[1]!
      state = streets.slice(2).join(", ")
      streets.length = 1
    }
    if (!city && streets.length > 1) city = streets.pop()!
    if (!city) return null
    const line = (s: string) => s.slice(0, LINE_MAX).trim()
    return {
      streetLine1: line(streets[0]!),
      ...(streets[1] ? { streetLine2: line(streets[1]) } : {}),
      city: line(city),
      ...(state ? { state } : {}),
      postalCode: last.postalCode,
      ...(last.country ? { country: last.country } : {}),
    }
  }
  // No postcode in the block: the first line that reads as `street, town` is the address.
  for (const candidate of block) {
    const address = commaAddress(candidate)
    if (address) return address
  }
  return null
}
