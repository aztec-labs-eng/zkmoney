/**
 * The sweep's grammar, on the byte strings `libs/leaf/src/tests.nr` proves under `sweep_chunk`.
 *
 * Every case here has a Noir twin asserting the same offsets, amounts and currencies, so the two
 * mirrors are pinned to one answer. The classifier cases hold the sweep to `@obsidion/mail-core`
 * on the forms both read: the largest figure the sweep finds is the figure the pay page compares
 * the proof against.
 */

import { candidates } from "@obsidion/mail-core"
import { describe, expect, it } from "vitest"

import { HALO_BACK, LEAF_WINDOW, MASK_EUR, MASK_GBP, MASK_USD } from "./constants"
import { sweepChunk, sweepWindow } from "./sweep"

const POUND = "£"
const EURO = "€"

/** One byte per character, the way the eight-bit body carries the two symbols. */
const bytes = (text: string): Uint8Array =>
  Uint8Array.from(text, (c) => (c === EURO ? 0x80 : c.charCodeAt(0) & 0xff))

/** `tests.nr`'s `window_of`: the chunk with its halos, zero off either end of the body. */
function windowOf(body: Uint8Array, start = 0, len = body.length): Uint8Array {
  const w = new Uint8Array(LEAF_WINDOW)
  for (let j = 0; j < LEAF_WINDOW; j++) {
    if (j + start < HALO_BACK) continue
    const bi = start + j - HALO_BACK
    if (bi < body.length && j < HALO_BACK + len + 64) w[j] = body[bi]!
  }
  return w
}

/** A bare figure carries no currency; the escrow reads the document's. */
const NAME: Record<number, string> = {
  0: "",
  0x474250: "GBP",
  0x555344: "USD",
  0x455552: "EUR",
}

const figures = (text: string): [number, bigint, string][] => {
  const body = bytes(text)
  return sweepChunk(windowOf(body), 0, body.length).map((r) => [
    r.offset,
    r.minor,
    NAME[r.currency]!,
  ])
}

const mask = (text: string): number => {
  const body = bytes(text)
  return sweepWindow(windowOf(body), 0, body.length).currencyMask
}

describe("the number shapes", () => {
  it("read continental grouping whole, and the Anglo and plain forms as before", () => {
    expect(
      figures(
        `Gesamtbetrag ${POUND}2.500,00 und 18.310,63 EUR und 1.234,56 EUR und 12,34 EUR und 1,234.56 EUR`,
      ),
    ).toEqual([
      [13, 250000n, "GBP"],
      [27, 1831063n, "EUR"],
      [45, 123456n, "EUR"],
      [62, 1234n, "EUR"],
      [76, 123456n, "EUR"],
    ])
  })

  it("do not start inside a dot-grouped figure", () => {
    expect(figures("Amount due 1.234,56 USD now")).toEqual([[11, 123456n, "USD"]])
  })

  it("refuse a number a digit touches at either end", () => {
    expect(
      figures(
        `Rechnung vom 02.08.2026 EUR ${POUND}1,234.567 and ${POUND}1,234 and 12.345 EUR and USD 1,234,567,890.12`,
      ),
    ).toEqual([])
  })
})

describe("the marks", () => {
  it("lead with a code on a word boundary, one space at most", () => {
    expect(figures("TOTAL USD 9,999.99 due, EUR 101.95 net, GBP1,234.56 gross")).toEqual([
      [6, 999999n, "USD"],
      [24, 10195n, "EUR"],
      [40, 123456n, "GBP"],
    ])
    // A number a code touches from behind is neither led nor bare; the other two are bare.
    expect(figures("XUSD 9,999.99 and USD  8.88 and usd 7.77")).toEqual([
      [23, 888n, ""],
      [36, 777n, ""],
    ])
  })

  it("trail with a symbol, one space at most", () => {
    expect(figures(`Summe 1.234,56 ${EURO} Total 1,234.56 ${POUND} due 744.00${POUND}`)).toEqual([
      [6, 123456n, "EUR"],
      [23, 123456n, "GBP"],
      [38, 74400n, "GBP"],
    ])
  })

  it("report a number between two marks once, at the mark that leads it", () => {
    expect(figures(`EUR 1.234,56 EUR and $5.00 USD and ${POUND} 9.99 ${POUND}`)).toEqual([
      [0, 123456n, "EUR"],
      [21, 500n, "USD"],
      [35, 999n, "GBP"],
    ])
  })

  it("still read the shapes the invoice vector carries", () => {
    expect(figures(`Grand Total: ${POUND}1,234.56 due`)).toEqual([[13, 123456n, "GBP"]])
    expect(figures(`Balance due ${POUND} 89.50 today`)).toEqual([[12, 8950n, "GBP"]])
    expect(figures("Total due 1,234.56 USD today")).toEqual([[10, 123456n, "USD"]])
    expect(figures("Invoice no. 12345 dated 12.04.2026 ref 2.10.3")).toEqual([])
  })
})

describe("the document currency", () => {
  // A heading names the currency once and every figure under it is bare. The leaf publishes the
  // figures with no currency and the heading's mark in the mask, whether the pen draws the rows as
  // lines or as one; the escrow stamps a bare pick with the document's one currency.
  const heading = `Item Qty Price ${EURO} Amount ${EURO}`
  const row = "1 Widget 1.234,56 1.234,56"
  const total = "Total: 1.234,56"
  const bare: [number, bigint, string][] = [
    [35, 123456n, ""],
    [44, 123456n, ""],
    [60, 123456n, ""],
  ]

  it("publishes the bare figures under a heading's mark, with the mark in the mask", () => {
    for (const sep of ["\n", " "]) {
      const text = [heading, row, total].join(sep)
      expect(figures(text)).toEqual(bare)
      expect(mask(text)).toBe(MASK_EUR)
    }
  })

  it("keeps a mark beside a figure as that figure's own", () => {
    const text = [heading, row, `${total} EUR`].join("\n")
    expect(figures(text)).toEqual([bare[0]!, bare[1]!, [60, 123456n, "EUR"]])
    expect(mask(text)).toBe(MASK_EUR)
  })

  it("reads a bare figure with no mark anywhere as a figure under no currency", () => {
    expect(figures("Total 2231.46 due on receipt")).toEqual([[6, 223146n, ""]])
    expect(mask("Total 2231.46 due on receipt")).toBe(0)
  })

  it("counts marks on word boundaries wherever they stand", () => {
    const text = `Prices in EUR. Paid in USDT, EURO, xGBP and GBPx; ${POUND} alone`
    expect(figures(text)).toEqual([])
    expect(mask(text)).toBe(MASK_EUR | MASK_GBP)
  })

  it("names two currencies where a marked figure stands under another document currency", () => {
    const text = "Prices in EUR. Total $5.00 today"
    expect(figures(text)).toEqual([[21, 500n, "USD"]])
    expect(mask(text)).toBe(MASK_EUR | MASK_USD)
  })

  it("gives a mark to the chunk that starts it, never to the one reading it as a halo", () => {
    const body = bytes(`${" ".repeat(253)}EUR USD end`)
    const cut = 256
    expect(sweepWindow(windowOf(body, 0, cut), 0, cut).currencyMask).toBe(MASK_EUR)
    expect(
      sweepWindow(windowOf(body, cut, body.length - cut), cut, body.length - cut).currencyMask,
    ).toBe(MASK_USD)
  })
})

describe("against the classifier", () => {
  const forms = [
    "TOTAL USD 9,999.99 and subtotal USD 9,000.00",
    `Summe 1.234,56 ${EURO} Netto 1.000,00 ${EURO}`,
    `Total ${POUND}744.00 Subtotal ${POUND}620.00 VAT ${POUND}124.00`,
    "Gesamtbetrag 18.310,63 EUR davon MwSt 2.923,63 EUR",
    "Amount due 1.234,56 USD now",
  ]

  it("finds the figures the classifier finds, largest first", () => {
    for (const text of forms) {
      const theirs = candidates(text).map((c) => c.cents)
      const mine = figures(text).map(([, minor]) => minor)
      expect(mine, text).toEqual(theirs)
    }
  })
})
