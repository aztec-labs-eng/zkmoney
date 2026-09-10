/**
 * Who the invoice says to pay, read off the document itself.
 *
 * The sending domain is who SIGNED the message, and that is what the escrow binds to. The payee is
 * who the document names, which is a different fact: a billing platform can sign for a supplier,
 * and a supplier's From display name is whatever their mail client put there. Both are shown, and
 * neither is presented as the other.
 *
 * A supplier names itself in two places a reader can find without layout: the line above its bank
 * block, where "Bachmann Catalyst GmbH" sits over "IBAN: DE…", and the letterhead, which is the
 * first line of the document. The bank block wins because it is the name on the account.
 */

const LEGAL_FORM =
  /\b(GmbH|AG|KG|OHG|e\.?\s?V\.?|UG|Ltd\.?|Limited|LLP|LLC|Inc\.?|Corp\.?|Co\.?|PLC|SARL|SAS|SA|SpA|S\.?r\.?l\.?|BV|B\.V\.|NV|N\.V\.|Oy|AB|ApS|A\/S|AS|Pty\.?|Sp\.? z o\.?o\.?|s\.r\.o\.|d\.o\.o\.)\b/i

/** A line that introduces the account block: the label of its first field. */
const BANK_LINE =
  /^\s*(IBAN|BIC|SWIFT|Bank|Bankverbindung|Account(?: no\.?| number)?|Sort code|Kontonummer|BLZ|Routing)\b/i

/** Digits and separators with no letters, or a line that is a label with nothing after it. */
const NOT_A_NAME = /^[\s\d.,:/#-]*$|^[^:]{0,20}:\s*$/

export interface Payee {
  name: string
  /** Where the name sat: over the bank block, or as the letterhead. */
  at: "bank" | "letterhead"
}

/** The payee named by document text, or null when no line reads as a company name. */
export function findPayee(text: string): Payee | null {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim())
  const named = (line: string) => line.length >= 3 && line.length <= 80 && !NOT_A_NAME.test(line)

  // The account block: the name on its own labelled line, else the company line just over it.
  const bank = lines.findIndex((line) => BANK_LINE.test(line))
  if (bank >= 0) {
    const value = lines[bank]!.replace(/^[^:]*:\s*/, "")
    if (named(value) && LEGAL_FORM.test(value)) return { name: value, at: "bank" }
    for (let i = bank - 1; i >= Math.max(0, bank - 2); i--) {
      const line = lines[i]!
      if (named(line) && LEGAL_FORM.test(line)) return { name: line, at: "bank" }
    }
  }

  // The letterhead: the first company-shaped line in the document.
  const head = lines.find((line) => named(line) && LEGAL_FORM.test(line))
  return head ? { name: head, at: "letterhead" } : null
}
