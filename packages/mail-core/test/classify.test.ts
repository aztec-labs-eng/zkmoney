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
  EMPH_WINDOW,
  features,
  LABEL_GAP,
  LABEL_WINDOW,
  LABELS,
  MIN_MARGIN,
  reference,
  REPEATS_CAP,
  score,
  WEIGHTS,
  type Features,
} from "../src/classify"

const HERE = dirname(fileURLToPath(import.meta.url))
const CIRCUIT = resolve(HERE, "../../contracts/circuits/zkEmail/src")

const source = (file: string): string => readFileSync(resolve(CIRCUIT, file), "utf8")

function globalValue(file: string, name: string): string {
  const found = source(file).match(new RegExp(`global ${name}\\s*:[^=]+=\\s*([\\s\\S]*?);`))
  if (!found) throw new Error(`${name} is no longer declared in ${file}`)
  return found[1]!.trim()
}

const numbers = (declared: string): number[] =>
  [...declared.matchAll(/-?\d+/g)].map((m) => Number(m[0]))

describe("the constants the circuit mirrors", () => {
  it("pins the weights, which the circuit hashes", () => {
    expect(numbers(globalValue("classify.nr", "WEIGHTS"))).toEqual(Object.values(WEIGHTS))
  })

  it("pins the label list, its lengths and its order", () => {
    const packed = [
      ...globalValue("classify.nr", "LABEL_PACKED").matchAll(/pack_str\("([^"]*)"\)/g),
    ]
    expect(packed.map((m) => m[1])).toEqual(LABELS.map(([label]) => label))
    expect(numbers(globalValue("classify.nr", "LABEL_LEN"))).toEqual(
      LABELS.map(([label]) => label.length),
    )
    expect(numbers(globalValue("classify.nr", "LABEL_WEIGHT"))).toEqual(
      LABELS.map(([, weight]) => weight),
    )
  })

  it("pins the windows the features are read over", () => {
    expect(Number(globalValue("classify.nr", "LABEL_WINDOW"))).toBe(LABEL_WINDOW)
    expect(Number(globalValue("classify.nr", "LABEL_GAP"))).toBe(LABEL_GAP)
    expect(Number(globalValue("classify.nr", "EMPH_WINDOW"))).toBe(EMPH_WINDOW)
    expect(Number(globalValue("classify.nr", "REPEATS_CAP"))).toBe(REPEATS_CAP)
    expect(Number(globalValue("classify.nr", "LABEL_MAX_LEN"))).toBe(
      Math.max(...LABELS.map(([label]) => label.length)),
    )
  })

  it("pins the margin the circuit asserts", () => {
    expect(Number(globalValue("main.nr", "MIN_MARGIN"))).toBe(MIN_MARGIN)
  })
})

/** Every feature vector the model can reach: the ranges each feature is constrained to. */
function reachable(): Features[] {
  const out: Features[] = []
  const labels = [...new Set(LABELS.map(([, weight]) => weight)), 0].sort((a, b) => a - b)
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
    expect(vectors).toHaveLength(384)
    for (const f of vectors) expect(Number.isInteger(score(f))).toBe(true)
  })

  // The weights admit exact relations, pairSum being a label step plus allSum among them, so the
  // same score is reached by different vectors. Under decimal weights those groups split into
  // values an epsilon apart and the sort settles them by rounding error instead of by offset.
  it("ties where decimal weights would have separated by an epsilon", () => {
    const decimals = { repeats: 1.6, label: 1.4, isMax: 1.2, pairSum: 2.0, allSum: 0.6, emph: 0.5 }
    const keys = Object.keys(WEIGHTS) as (keyof Features)[]
    const asDecimal = (f: Features) => keys.reduce((s, k) => s + decimals[k] * f[k], 0)

    const groups = new Map<number, Features[]>()
    for (const f of vectors) groups.set(score(f), [...(groups.get(score(f)) ?? []), f])
    const split = [...groups.values()].filter((g) => new Set(g.map(asDecimal)).size > 1)

    expect(groups.size).toBe(152)
    expect(split.length).toBe(90)
  })
})

/**
 * Three candidates that tie, two of them a different amount from the third.
 *
 * `Amount due £40.00` scores 160 + 420, and each `amount £100.00` scores 320 + 140 + 120, so all
 * three reach 580 and the earliest offset takes it. Under decimal weights the same features come
 * out as 5.799999999999999 against 5.8 and the £100.00 wins, which is the amount the circuit would
 * not have picked. The filler between them is what keeps `amount due` outside the later figures'
 * label gap.
 */
const TIED = [
  "Invoice INV-2026-118",
  "Amount due £40.00",
  "Thank you for your custom. Please quote the reference above on any remittance advice you send to the accounts office, and keep this note for your records.",
  "Contract amount £100.00",
  "Instalment plan: the contract amount £100.00 runs over three months.",
].join("\n")

describe("agreeing with the circuit's argmax", () => {
  const found = candidates(TIED)
  const scores = found.map((_, i) => score(features(TIED, found, i)))

  it("reads the same three figures the circuit's scan admits", () => {
    expect(found.map((c) => [c.offset, decimal(c.cents)])).toEqual([
      [32, "40.00"],
      [210, "100.00"],
      [255, "100.00"],
    ])
    expect(scores).toEqual([580, 580, 580])
  })

  it("breaks the tie by offset, as the circuit does", () => {
    expect(decimal(classify(TIED)!.cents)).toBe("40.00")
  })

  // The regression itself: decimal weights pick the other amount off the same feature vectors.
  it("would have picked the other amount under decimal weights", () => {
    const decimals = { repeats: 1.6, label: 1.4, isMax: 1.2, pairSum: 2.0, allSum: 0.6, emph: 0.5 }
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

describe("finding the figures", () => {
  it("takes a leading symbol or a trailing code", () => {
    const found = candidates("Total £1,234.56, or 99.00 EUR, or $7.05")
    expect(found.map((c) => [c.currency, decimal(c.cents)])).toEqual([
      ["GBP", "1234.56"],
      ["EUR", "99.00"],
      ["USD", "7.05"],
    ])
  })

  it("reads a comma decimal separator", () => {
    expect(decimal(candidates("Total €49,90")[0]!.cents)).toBe("49.90")
  })

  it("finds nothing in a body with no figure", () => {
    expect(candidates("Please see the attached invoice.")).toEqual([])
    expect(classify("Please see the attached invoice.")).toBeNull()
  })
})

describe("the label in front of a figure", () => {
  const labelOf = (body: string): number => features(body, candidates(body), 0).label

  it("takes the longest label, not the nearest", () => {
    expect(labelOf("Total amount due £10.00")).toBe(3)
    expect(labelOf("Subtotal £10.00")).toBe(-2)
    expect(labelOf("Total before tax £10.00")).toBe(-2)
    expect(labelOf("VAT £10.00")).toBe(-3)
    expect(labelOf("Total £10.00")).toBe(2)
  })

  it("ignores a label further from the figure than the gap allows", () => {
    expect(labelOf(`Total ${"x".repeat(LABEL_GAP)} £10.00`)).toBe(0)
    expect(labelOf(`Total ${"x".repeat(LABEL_GAP - 2)} £10.00`)).toBe(2)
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
