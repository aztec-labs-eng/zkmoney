/**
 * The classifier, and its agreement with `classify.nr`.
 *
 * The circuit is a hand port of this file, and both score the same bytes and pick from the same
 * list. A body they read differently is a figure the extension shows a payer and the proof denies,
 * so the constants the two hold are read out of the Noir source here rather than trusted to stay
 * equal, and the arithmetic that ranks candidates is pinned to the units the circuit ranks in.
 */

import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  ambiguous,
  candidates,
  classify,
  decimal,
  decimalScore,
  documentCurrency,
  EMPH_WINDOW,
  features,
  LABEL_GAP,
  LABEL_WINDOW,
  LABELS,
  MAX_GROUPS,
  MAX_WHOLE_DIGITS,
  MIN_MARGIN,
  reference,
  REPEATS_CAP,
  score,
  WEIGHTS,
  type Features,
} from "../src/classify"

const HERE = dirname(fileURLToPath(import.meta.url))
const CIRCUIT = resolve(HERE, "../../contracts/circuits/zkEmail/src")

const CLAIM = resolve(HERE, "../../contracts/circuits/invoiceTree/libs/claim/src")
const ESCROW = resolve(HERE, "../../contracts/circuits/invoiceTree/libs/escrow/src")

const source = (file: string): string => readFileSync(resolve(CIRCUIT, file), "utf8")

/** The claim library's own constants, which the chain carries rather than the classifier. */
const claimSource = (file: string): string => readFileSync(resolve(CLAIM, file), "utf8")

function claimGlobal(file: string, name: string): string {
  const found = claimSource(file).match(new RegExp(`global ${name}\\s*:[^=]+=\\s*([\\s\\S]*?);`))
  if (!found) throw new Error(`${name} is no longer declared in ${file}`)
  return found[1]!.trim()
}

/** The escrow's own scoring constants. It cannot import the monolith's: `zkEmail` is a bin crate. */
function escrowGlobal(name: string): string {
  const source = readFileSync(resolve(ESCROW, "score.nr"), "utf8")
  const found = source.match(new RegExp(`global ${name}\\s*:[^=]+=\\s*([^;]*);`))
  if (!found) throw new Error(`${name} is no longer declared in score.nr`)
  return found[1]!.trim()
}

function globalValue(file: string, name: string): string {
  const found = source(file).match(new RegExp(`global ${name}\\s*:[^=]+=\\s*([\\s\\S]*?);`))
  if (!found) throw new Error(`${name} is no longer declared in ${file}`)
  return found[1]!.trim()
}

const numbers = (declared: string): number[] =>
  [...declared.matchAll(/-?\d+/g)].map((m) => Number(m[0]))

/** The circuit reads one byte per character, so a label's byte length is its JavaScript length. */
const byteLength = ([label]: readonly [string, number]): number => label.length

/** The labels a Noir table packs, in order: `pack_str` literals and `pack_bytes` Latin-1 arrays. */
function packedLabels(declared: string): string[] {
  return [...declared.matchAll(/pack_str\("([^"]*)"\)|pack_bytes\(\[([^\]]*)\]\)/g)].map((m) =>
    m[1] !== undefined
      ? m[1]
      : String.fromCharCode(...m[2]!.split(",").map((byte) => Number(byte.trim()))),
  )
}

const LEAF = resolve(HERE, "../../contracts/circuits/invoiceTree/libs/leaf/src")

/**
 * What the LEAF has not caught up with.
 *
 * There are two Noir tables. `zkEmail/src/classify.nr`, the monolith's, carries this file's
 * table and is held to it below. `invoiceTree/libs/leaf/src/features.nr` carries 16 labels of its
 * own and is held to the extension's mirror of it (`mail-extension/test/tree/leafMirror.test.ts`),
 * because that mirror is what lets the escrow's candidate chain open at all.
 *
 * Porting this table into the leaf is measured and does not fit: 67 labels put the final leaf at
 * 2,171,087 gates against the 1.8M wasm32 wall, 371,087 over, and the interior leaf at 2,218,102;
 * that is 8,109 gates a label, so five would fit under the wall and the rest would not.
 * `invoice_claim`'s `CHUNK_BYTES` carries the numbers and what would have to change. Asserted
 * here as the gap it is, so closing it is what breaks this and drifting further breaks it sooner.
 */
const LEAF_PORT = { labels: 16 }

describe("the constants the circuit mirrors", () => {
  it("pins the weights, which the circuit hashes", () => {
    expect(numbers(globalValue("classify.nr", "WEIGHTS"))).toEqual(Object.values(WEIGHTS))
  })

  it("carries the reference's label table, in its order", () => {
    expect(packedLabels(globalValue("classify.nr", "LABEL_PACKED"))).toEqual(
      LABELS.map(([label]) => label),
    )
    expect(numbers(globalValue("classify.nr", "LABEL_WEIGHT"))).toEqual(
      LABELS.map(([, weight]) => weight),
    )
    expect(numbers(globalValue("classify.nr", "LABEL_LEN"))).toEqual(LABELS.map(byteLength))
    expect(Number(globalValue("classify.nr", "NUM_LABELS"))).toBe(LABELS.length)
  })

  // The circuit reads Latin-1, so a label is only portable when every character has a byte.
  it("sizes the circuit's window for the longest label, and spells every label in Latin-1", () => {
    expect(Number(globalValue("classify.nr", "LABEL_MAX_LEN"))).toBe(
      Math.max(...LABELS.map(byteLength)),
    )
    expect(new Set(LABELS.map(([label]) => label)).size).toBe(LABELS.length)
    for (const [label] of LABELS)
      expect(Math.max(...[...label].map((c) => c.charCodeAt(0)))).toBeLessThan(256)
  })

  it("holds the leaf's label table where it stands, so drift in it is caught", () => {
    const features = readFileSync(resolve(LEAF, "features.nr"), "utf8")
    const declared = features.match(/global LABEL_PACKED\s*:[^=]+=\s*([\s\S]*?);/)
    if (!declared) throw new Error("LABEL_PACKED is no longer declared in features.nr")
    expect(packedLabels(declared[1]!)).toHaveLength(LEAF_PORT.labels)
  })

  /**
   * `absorb` carries a label weight as `LABEL_BIAS + weight` in a u8 and range-checks it against
   * `LABEL_WEIGHT_MAX`, so a reference weight above that would have no witness: the leaf could not
   * report the figure the document names as the payable.
   */
  it("lets the candidate chain carry every weight the reference uses", () => {
    const chainMax = Number(claimGlobal("candidate.nr", "LABEL_WEIGHT_MAX"))
    expect(Math.max(...LABELS.map(([, weight]) => weight))).toBeLessThanOrEqual(chainMax)
    expect(Math.min(...LABELS.map(([, weight]) => weight))).toBeGreaterThanOrEqual(-chainMax)
  })

  /**
   * The escrow scores the four global features itself, so it holds a THIRD copy of the weights.
   * It cannot import the monolith's: `zkEmail` is a bin crate and nargo does not let one binary
   * depend on another, which is the same wall the DKIM verifier hit before it became a lib.
   */
  it("pins the escrow's copy of the weights, which scores what a payer is paid", () => {
    expect(Number(escrowGlobal("W_REPEATS"))).toBe(WEIGHTS.repeats)
    expect(Number(escrowGlobal("W_LABEL"))).toBe(WEIGHTS.label)
    expect(Number(escrowGlobal("W_IS_MAX"))).toBe(WEIGHTS.isMax)
    expect(Number(escrowGlobal("W_PAIR_SUM"))).toBe(WEIGHTS.pairSum)
    expect(Number(escrowGlobal("W_ALL_SUM"))).toBe(WEIGHTS.allSum)
    expect(Number(escrowGlobal("W_EMPH"))).toBe(WEIGHTS.emph)
    expect(Number(escrowGlobal("REPEATS_CAP"))).toBe(REPEATS_CAP)
  })

  it("pins the margin the circuit asserts", () => {
    expect(Number(globalValue("main.nr", "MIN_MARGIN"))).toBe(MIN_MARGIN)
  })
})

/** Every feature vector the model can reach: the ranges each feature is constrained to. */
function reachable(): Features[] {
  const out: Features[] = []
  const labels = [...new Set([...LABELS.map(([, weight]) => weight), 0])].sort((a, b) => a - b)
  for (let repeats = 1; repeats <= REPEATS_CAP; repeats += 1)
    for (const label of labels)
      for (const isMax of [0, 1])
        for (const pairSum of [0, 1])
          for (const allSum of [0, 1])
            for (const emph of [0, 1]) out.push({ repeats, label, isMax, pairSum, allSum, emph })
  return out
}

describe("scoring in the circuit's units", () => {
  const vectors = reachable()

  it("scores every reachable vector as an integer", () => {
    expect(vectors).toHaveLength(320)
    for (const f of vectors) expect(Number.isInteger(score(f))).toBe(true)
  })

  // The weights admit exact relations, so the same score is reached by different vectors. Under decimal weights those groups split into
  // values an epsilon apart and the sort settles them by rounding error instead of by offset.
  it("ties where decimal weights would have separated by an epsilon", () => {
    const decimals = { repeats: 1.6, label: 1.4, isMax: 1.2, pairSum: 4.0, allSum: 0.6, emph: 0.5 }
    const keys = Object.keys(WEIGHTS) as (keyof Features)[]
    const asDecimal = (f: Features) => keys.reduce((s, k) => s + decimals[k] * f[k], 0)

    const groups = new Map<number, Features[]>()
    for (const f of vectors) groups.set(score(f), [...(groups.get(score(f)) ?? []), f])
    const split = [...groups.values()].filter((g) => new Set(g.map(asDecimal)).size > 1)

    expect(groups.size).toBe(208)
    expect(split.length).toBe(50)
  })
})

/**
 * Three candidates that tie, two of them a different amount from the third.
 *
 * The bare `£40.00` scores 160 and each `Subtotal £100.00` scores 320 - 280 + 120, so all three
 * reach 160 and the earliest offset takes it. Under decimal weights the same features come out as
 * 1.6 against 1.6000000000000003 and the £100.00 wins, which is the amount the circuit would not
 * have picked. The filler between them is what keeps the first figure out of the subtotals' reach.
 */
const TIED = [
  "Invoice INV-2026-118",
  "£40.00 charged for the work described above.",
  "Please quote the reference on any remittance advice you send to the accounts office, and keep this note for your records. The figures below restate the position.",
  "Subtotal £100.00",
  "Subtotal £100.00",
].join("\n")

describe("agreeing with the circuit's argmax", () => {
  const found = candidates(TIED)
  const scores = found.map((_, i) => score(features(TIED, found, i)))

  it("reads the same three figures the circuit's scan admits", () => {
    expect(found.map((c) => [c.offset, decimal(c.cents)])).toEqual([
      [22, "40.00"],
      [238, "100.00"],
      [255, "100.00"],
    ])
    expect(scores).toEqual([160, 160, 160])
  })

  it("breaks the tie by offset, as the circuit does", () => {
    expect(decimal(classify(TIED)!.cents)).toBe("40.00")
  })

  // The regression itself: decimal weights pick the other amount off the same feature vectors.
  it("would have picked the other amount under decimal weights", () => {
    const decimals = { repeats: 1.6, label: 1.4, isMax: 1.2, pairSum: 4.0, allSum: 0.6, emph: 0.5 }
    const keys = Object.keys(WEIGHTS) as (keyof Features)[]
    const ranked = found
      .map((c, i) => {
        const f = features(TIED, found, i)
        return { c, score: keys.reduce((s, k) => s + decimals[k] * f[k], 0) }
      })
      .sort((a, b) => b.score - a.score || a.c.offset - b.c.offset)
    expect(decimal(ranked[0]!.c.cents)).toBe("100.00")
  })

  // Why the divergence has not yet produced a wrong proof: a tie across two amounts leaves no gap,
  // and both sides refuse a pick with none. Nothing structural holds that, and the payer is shown
  // the figure before the refusal, so the units are what the agreement rests on.
  it("carries no margin, so both sides refuse it", () => {
    expect(classify(TIED)!.margin).toBe(0)
    expect(ambiguous(classify(TIED)!)).toBe(true)
  })
})

describe("the currency the body is written in", () => {
  it("takes the one currency the body names, as a symbol or as a code", () => {
    expect(documentCurrency("Total 49.99 EUR")).toBe("EUR")
    expect(documentCurrency("Unit Price € Amount €")).toBe("EUR")
  })

  // Two currencies make every sum below meaningless, so the body yields nothing rather than a set
  // that adds pounds to dollars.
  it("names none when the body names two, and then there are no figures", () => {
    expect(documentCurrency("£10.00 or $12.00")).toBeNull()
    expect(candidates("£10.00 or $12.00")).toEqual([])
  })

  it("names none when the body names none", () => {
    expect(documentCurrency("Total 10.00")).toBeNull()
    expect(candidates("Total 10.00")).toEqual([])
  })

  it("takes the currency a label declares when the page shows a second one", () => {
    const body =
      "Währung: GBP\nSteuerbetrag in GBP 12,00\nSteuerbetrag in EUR 14,00\nBrutto 112,00\n"
    expect(documentCurrency(body)).toBe("GBP")
    // The EUR figure is a conversion the page shows, not an amount in the document's currency.
    expect(candidates(body).map((c) => c.cents)).toEqual([1200n, 11200n])
  })

  it("drops a symbol that never stands beside a figure", () => {
    expect(documentCurrency("Total £10.00\n$#%Ä$MDQ garbage from a font\n")).toBe("GBP")
    expect(documentCurrency("£10.00 or $12.00")).toBeNull()
  })
})

describe("finding the figures", () => {
  // The totals block of a real invoice is bare: the currency is stated once, in a column heading
  // or against the amount due, and the figures the invoice adds up sit under it unmarked.
  it("reads a figure carrying no mark of its own", () => {
    const body = "Amount due £2,231.46\nSubtotal 1,859.55\nTotal VAT 371.91\nTotal 2,231.46"
    expect(candidates(body).map((c) => [c.currency, decimal(c.cents)])).toEqual([
      ["GBP", "2231.46"],
      ["GBP", "1859.55"],
      ["GBP", "371.91"],
      ["GBP", "2231.46"],
    ])
  })

  it("reads both grouping conventions", () => {
    expect(decimal(candidates("Total £1,234.56")[0]!.cents)).toBe("1234.56")
    expect(decimal(candidates("Summe 1.234,56 EUR")[0]!.cents)).toBe("1234.56")
    expect(decimal(candidates("Total €49,90")[0]!.cents)).toBe("49.90")
  })

  it("takes no figure out of a date", () => {
    expect(candidates("Rechnung € vom 02.08.2026 bis 01.09.2026")).toEqual([])
  })

  it("does not start a figure inside a longer number", () => {
    expect(candidates("Total € 1.234.567,89").map((c) => decimal(c.cents))).toEqual(["1234567.89"])
  })

  // A run the circuit cannot parse is no figure on either side, rather than a figure here and a
  // body it has no witness for there.
  it("reads no more digits or groups than the circuit does", () => {
    expect(candidates(`Total € ${"1".repeat(MAX_WHOLE_DIGITS)}.00`)).toHaveLength(1)
    expect(candidates(`Total € ${"1".repeat(MAX_WHOLE_DIGITS + 1)}.00`)).toEqual([])
    expect(candidates(`Total € 1${".234".repeat(MAX_GROUPS)},56`)).toHaveLength(1)
    expect(candidates(`Total € 1${".234".repeat(MAX_GROUPS + 1)},56`)).toEqual([])
  })

  it("finds nothing in a body with no figure", () => {
    expect(candidates("Please see the attached invoice.")).toEqual([])
    expect(classify("Please see the attached invoice.")).toBeNull()
  })
})

describe("the label in front of a figure", () => {
  const labelOf = (body: string): number => features(body, candidates(body), 0).label

  // The nearest end wins and a tie on it goes to the longest, so a compound reads whole: the row
  // is "total tax" rather than the "total" it opens with or the "tax" it closes with.
  it("takes the label ending nearest the figure", () => {
    expect(labelOf("Amount due £10.00")).toBe(8)
    expect(labelOf("Subtotal £10.00")).toBe(-2)
    expect(labelOf("Total before tax £10.00")).toBe(-2)
    expect(labelOf("Total tax £10.00")).toBe(-3)
    expect(labelOf("VAT £10.00")).toBe(-3)
    expect(labelOf("Total £10.00")).toBe(1)
  })

  // A phrase that negates the label inside it has to be listed to end nearer than it.
  it("reads a phrase that negates the label inside it", () => {
    expect(labelOf("Gesamtbetrag £10.00")).toBe(1)
    expect(labelOf("Gesamtbetrag der Zuschläge £10.00")).toBe(-3)
    expect(labelOf("Total HT £10.00")).toBe(-2)
  })

  it("names the payable by the words that name only it", () => {
    expect(labelOf("Total Payable £10.00")).toBe(8)
    expect(labelOf("Reste à payer 0,00 EUR")).toBe(8)
    expect(labelOf("K úhradě 10,00 EUR")).toBe(8)
  })

  // "Gesamt" and "Summe" head a line-item column as often as they name a row, so the bare word
  // says nothing and the compounds that name the gross keep the +1.
  it("gives a word that heads a column no weight and its compounds the total's", () => {
    expect(labelOf("Einzel/€ Gesamt/€ £10.00")).toBe(0)
    expect(labelOf("Gesamtpreis in € £10.00")).toBe(0)
    expect(labelOf("Einzelpreis Summe £10.00")).toBe(0)
    expect(labelOf("Gesamtsumme £10.00")).toBe(1)
    expect(labelOf("Bruttosumme £10.00")).toBe(1)
    expect(labelOf("Endsumme £10.00")).toBe(1)
    expect(labelOf("Kopumā: £10.00")).toBe(1)
    expect(labelOf("Overall: £10.00")).toBe(1)
  })

  it("reads an identifier heading as no label rather than as tax", () => {
    expect(labelOf("Charges VAT ID £10.00")).toBe(0)
    expect(labelOf("VAT £10.00")).toBe(-3)
  })

  // Both sides fold ASCII and nothing else, so an upper-case accent matches no entry.
  it("folds only ASCII, as the circuit's bytes do", () => {
    expect(labelOf("NET A PAYER £10.00")).toBe(8)
    expect(labelOf("NET À PAYER £10.00")).toBe(0)
  })

  // `Total ` ends five bytes in and the figure starts three past the filler, so the gap is the
  // filler plus three.
  it("ignores a label further from the figure than the gap allows", () => {
    expect(labelOf(`Total ${"x".repeat(LABEL_GAP - 3)} £10.00`)).toBe(1)
    expect(labelOf(`Total ${"x".repeat(LABEL_GAP - 2)} £10.00`)).toBe(0)
  })

  // A label applies to the FIRST figure after it. Without that, a row heading reaches down its
  // column and scores every figure printed under it.
  it("stops at the figure in between", () => {
    const body = "Amount due £10.00 and 20.00"
    const found = candidates(body)
    expect(features(body, found, 0).label).toBe(8)
    expect(features(body, found, 1).label).toBe(0)
  })
})

describe("the features over the whole set", () => {
  it("counts repeats up to the cap and no further", () => {
    const body = `Paid ${"£12.00 ".repeat(6)}`
    expect(features(body, candidates(body), 0).repeats).toBe(REPEATS_CAP)
  })

  it("marks the figure the others add up to", () => {
    const body = "Net £80.00 VAT £20.00 Grand total £100.00"
    const found = candidates(body)
    const last = features(body, found, 2)
    expect([last.pairSum, last.allSum, last.isMax]).toEqual([1, 1, 1])
    expect(features(body, found, 0).pairSum).toBe(0)
  })

  it("does not pair a figure with itself", () => {
    const body = "Deposit £50.00 and a balance of £50.00 against £100.00 in all"
    const found = candidates(body)
    expect(features(body, found, 2).pairSum).toBe(0)
  })

  it("reads emphasis markup in front of the figure", () => {
    expect(features("Owed <b>£10.00</b>", candidates("Owed <b>£10.00</b>"), 0).emph).toBe(1)
    const wide = `<b>x</b>${"y".repeat(EMPH_WINDOW)} £10.00`
    expect(features(wide, candidates(wide), 0).emph).toBe(0)
  })
})

/*
 * The ordering the model is built on: a word that names the remainder beats the sums that find the
 * gross.
 *
 * `isMax` and `pairSum` both point at the grand total, which is not what is owed once anything is
 * prepaid, and no other feature can tell the two rows apart. So the payable band is set above every
 * advantage the rest of the model can hand a rival: 1120 against the 1110 that separates the best
 * possible other features from the worst. Neither side can move one weight without this failing.
 *
 * What bounds it is the width of the band. Everything the vocabulary is less sure of — "total",
 * "gesamt", "brutto" — sits at 1, where the sums still decide.
 */
describe("vocabulary against arithmetic", () => {
  const best = (label: number): Features => ({
    repeats: REPEATS_CAP,
    label,
    isMax: 1,
    pairSum: 1,
    allSum: 1,
    emph: 1,
  })
  const worst = (label: number): Features => ({
    repeats: 1,
    label,
    isMax: 0,
    pairSum: 0,
    allSum: 0,
    emph: 0,
  })

  const PAYABLE = Math.max(...LABELS.map(([, weight]) => weight))

  it("puts the payable band above everything the other features can be worth", () => {
    expect(score(worst(PAYABLE))).toBeGreaterThan(score(best(0)))
  })

  it("leaves a total that does not say which one to the sums", () => {
    expect(score(worst(1))).toBeLessThan(score(worst(0)) + WEIGHTS.isMax + WEIGHTS.pairSum)
  })

  it("picks the figure a word names over the figure the body adds up to", () => {
    const body = "Amount due £50.00\nNet 300.00\nVAT 60.00\n360.00\n"
    const pick = classify(body)!
    expect(decimal(pick.cents)).toBe("50.00")
    expect(ambiguous(pick)).toBe(false)
  })

  // A prepaid invoice in miniature: the sums reach "Bruttosumme" and only "Zahlbetrag" reaches
  // what the buyer still owes, which is 36 times smaller.
  it("picks the remainder on an invoice that states a prepayment", () => {
    const body = [
      "Rechnungssumme ohne USt. 15.387,08 EUR",
      "Steuerbetrag 2.923,55",
      "Bruttosumme 18.310,63",
      "Erhaltene Anzahlungen -17.808,00",
      "Zahlbetrag 502,63",
    ].join("\n")
    expect(decimal(classify(body)!.cents)).toBe("502.63")
  })
})

/*
 * The shapes the corpus refused, in miniature. Each is a page the model got right by too little,
 * and the label that misfired is the one the table now neutralises or names.
 */
describe("what the corpus taught the table", () => {
  it("does not let a column heading label the first line item", () => {
    const body = [
      "Pos. Bezeichnung Menge Einzelpreis Summe",
      "1 Entwurf 1 1800,00 1800,00",
      "2 Satz 1 950,00 950,00",
      "Gesamtbetrag: 2750,00 EUR",
    ].join("\n")
    const pick = classify(body)!
    expect(decimal(pick.cents)).toBe("2750.00")
    expect(ambiguous(pick)).toBe(false)
  })

  it("takes the total payable over a line item repeated down a Total Charge column", () => {
    const body = [
      "Total Payable £182.00",
      "Date Service Charge Expenses Total Charge",
      "02/07 Care £28.00 N/A £28.00",
      "03/07 Care £28.00 N/A £28.00",
      "£182.00 £0.00 £182.00",
    ].join("\n")
    const pick = classify(body)!
    expect(decimal(pick.cents)).toBe("182.00")
    expect(ambiguous(pick)).toBe(false)
  })

  it("shows a lone figure under a heading that names an identifier", () => {
    const body = "Invoice Number Invoice Date Charges VAT ID\n34278587 6/18/2017 $56,651.49 PT123"
    const pick = classify(body)!
    expect(decimal(pick.cents)).toBe("56651.49")
    expect(ambiguous(pick)).toBe(false)
  })

  // A paid invoice prints its gross four times, once under a +1 word. The payable band clears that
  // until the line items add up to the gross as well, and then no band short of the payable's could
  // be wider without the gross winning outright: it is refused, never shown.
  it("never shows the gross of a paid invoice", () => {
    const paid = [
      "Total HT 15,00 EUR",
      "Total TTC 15,00",
      "Payé 15,00",
      "Reste à payer 0,00",
      "08/08/2011 15,00 Paiement",
    ]
    const remainder = classify(paid.join("\n"))!
    expect(decimal(remainder.cents)).toBe("0.00")
    expect(ambiguous(remainder)).toBe(false)

    const summing = classify(["Article 5,00", "Article 10,00", ...paid].join("\n"))!
    expect(decimal(summing.cents)).toBe("15.00")
    expect(summing.margin).toBe(80)
    expect(ambiguous(summing)).toBe(true)
  })
})

describe("the margin", () => {
  it("is the gap to the best different amount", () => {
    const body = "Net £80.00 VAT £20.00 Grand total £100.00"
    const found = candidates(body)
    const scores = found.map((_, i) => score(features(body, found, i)))
    const pick = classify(body)!
    expect(decimal(pick.cents)).toBe("100.00")
    expect(pick.margin).toBe(Math.max(...scores) - Math.max(scores[0]!, scores[1]!))
  })

  // A repeated figure agrees with itself, so it is not its own rival and the margin is unaffected.
  it("does not count the same amount twice as a rival", () => {
    const once = classify("Amount due £75.00")!
    const twice = classify("Amount due £75.00, that is £75.00")!
    expect(twice.cents).toBe(once.cents)
    expect(twice.candidates).toBe(2)
  })

  /*
   * With one distinct amount there is no rival and the gap is taken against zero, so the winner's
   * own score stands in for it. The circuit does the same, and MIN_MARGIN then reads as a floor
   * under a lone figure rather than as a gap. Pinned here so neither side can move it alone.
   */
  it("is the winner's own score when the body names one amount", () => {
    const body = "Amount due £75.00"
    const pick = classify(body)!
    expect(pick.margin).toBe(score(features(body, candidates(body), 0)))
    expect(ambiguous(pick)).toBe(false)
  })

  it("refuses a lone figure whose own score is under the floor", () => {
    const pick = classify("VAT £20.00")!
    expect(pick.margin).toBe(160 - 420 + 120)
    expect(ambiguous(pick)).toBe(true)
  })

  /*
   * Two amounts the model barely separates. The larger is the maximum and the smaller is
   * emphasised, which leaves 70 hundredths between them. Emphasis is the only feature small enough
   * to get close: any two distinct amounts differ by `isMax` alone, so a gap under the floor takes
   * a body that argues for the smaller figure.
   */
  it("refuses two amounts the model cannot separate", () => {
    const body = `Total <b>£10.00</b> on the first line.${"x".repeat(
      EMPH_WINDOW + 20,
    )} total £20.00`
    const pick = classify(body)!
    expect(pick.margin).toBe(70)
    expect(ambiguous(pick)).toBe(true)
  })
})

describe("reading a score", () => {
  it("prints hundredths as a decimal", () => {
    expect(decimalScore(580)).toBe("5.80")
    expect(decimalScore(-140)).toBe("-1.40")
    expect(decimalScore(0)).toBe("0.00")
  })
})

describe("the invoice reference", () => {
  it("takes a token with a digit under an invoice label", () => {
    expect(reference("Invoice No: TC-4471")).toBe("TC-4471")
    expect(reference("Receipt #90210")).toBe("90210")
  })

  it("takes nothing from a token with no digit in it", () => {
    expect(reference("Invoice reference attached")).toBeNull()
    expect(reference(null)).toBeNull()
  })
})

// The property both classifier lanes existed to deliver, kept implementation-independent so it
// survives a re-tuning of the weights: an invoice with a prepayment prints a gross the sums point
// at and a remainder only its own words name, and the payer owes the remainder.
describe("what the document names beats what it adds up to", () => {
  it("picks the figure the body names over the figure it adds up to", () => {
    const pick = classify("Amount due £50.00\nNet 300.00\nVAT 60.00\n360.00\n")!
    expect(decimal(pick.cents)).toBe("50.00")
    expect(ambiguous(pick)).toBe(false)
  })

  // Sums still rank the figures the document says nothing about.
  it("still picks the summing maximum when no figure is named", () => {
    expect(decimal(classify("Net £300.00\nVAT 60.00\nTotal 360.00\n")!.cents)).toBe("360.00")
  })
})
