/**
 * The differential harness: the same bodies, scored by `classify.ts` and by `classify.nr`.
 *
 * The constants test next door pins what the two implementations HOLD. This pins what they DO.
 * Vectors are generated from the reference here and emitted as a Noir test module the circuit's own
 * `nargo test` runs, so a divergence in the scan, the label rule or the tie-break fails on the
 * circuit side with the reference's answer in the assertion.
 *
 * Bodies go in as bytes, never as a Noir string literal: the circuit reads `£` as the single byte
 * 0xa3 and a literal would carry it as the two UTF-8 bytes 0xc2 0xa3, which is a different body.
 *
 * Regenerate with UPDATE_VECTORS=1; the default run asserts the committed file is current, so a
 * weight change that is not carried across fails here rather than in a proof. Layout is `nargo
 * fmt`'s to decide, so the comparison is on the tokens rather than on the line breaks.
 */

import { describe, expect, it } from "vitest"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { candidates, classify, decimal } from "../src/classify"

const HERE = dirname(fileURLToPath(import.meta.url))
const VECTORS = resolve(HERE, "../../contracts/circuits/zkEmail/src/vectors.nr")

/** ISO-4217 packed big-endian, the form `Picked.currency` carries. */
const CODE: Record<string, string> = {
  GBP: "0x474250",
  USD: "0x555344",
  EUR: "0x455552",
}

/**
 * Bodies chosen for the features they separate, not for looking like invoices.
 *
 * Each one must decide the pick on a different feature, so a divergence names the feature that
 * broke rather than reporting that some invoice came out wrong.
 */
const CORPUS: readonly (readonly [string, string])[] = [
  // pair_sum: the total is the subtotal plus the tax, and nothing else is.
  [
    "pair_sum_carries_the_total",
    "Subtotal \xa3620.00\nTotal Tax \xa3124.00\nTotal due \xa3744.00\n",
  ],
  // label: the nearest end wins and a tie on it goes to the longest, so the VAT row reads as
  // "total tax" rather than as the "total" or the "tax" inside it.
  ["nearest_label_wins", "Total \xa310.00\nTotal Tax \xa32.00\n"],
  // A label reaches the first figure after it and no further.
  ["a_label_stops_at_the_figure_between", "Amount due \xa310.00 and 20.00\n"],
  // Figures carrying no mark of their own, under the currency the body states once.
  [
    "bare_figures_under_the_document_currency",
    "Amount due \xa32,231.46\nSubtotal 1,859.55\nTotal VAT 371.91\nTotal 2,231.46\n",
  ],
  // The other grouping convention, with the labels that go with it.
  [
    "german_grouping",
    "Rechnungsbetrag 2.500,00 EUR\nZwischensumme 2.100,84\nUmsatzsteuer 399,16\n",
  ],
  // The ordering the model rests on: the figure a word names as owed, over the figure the body
  // adds up to. The sums reach the gross, which is not what is owed once anything is prepaid.
  ["the_payable_label_outranks_the_sums", "Amount due \xa350.00\nNet 300.00\nVAT 60.00\n360.00\n"],
  // The same shape as a German invoice states it: only "Zahlbetrag" reaches the remainder.
  [
    "a_prepayment_leaves_the_remainder",
    "Bruttosumme 18.310,63 EUR\nErhaltene Anzahlungen -17.808,00\nZahlbetrag 502,63\n",
  ],
  // A phrase that negates the label inside it: "Gesamtbetrag der Zuschläge" is total SURCHARGES,
  // and only the longer entry ending nearer keeps the "gesamtbetrag" from reading as a total.
  [
    "a_phrase_negates_the_label_inside_it",
    "Gesamtbetrag der Zuschl\xe4ge 3,00 EUR\nBruttosumme 518,99\n",
  ],
  // is_max alone, with every label neutral.
  ["is_max_with_no_label", "Line one \xa35.00\nLine two \xa37.50\n"],
  // repeats: the same amount three times outscores a larger one seen once.
  [
    "repeats_outweigh_a_single_larger",
    "Fee \xa320.00\nFee \xa320.00\nFee \xa320.00\nOther \xa325.00\n",
  ],
  // A trailing ISO code rather than a leading symbol.
  ["trailing_iso_code", "Amount due 49.99 EUR\nDelivery 4.99 EUR\n"],
  // Negative labels: every figure is discouraged, so the margin is what decides.
  ["negative_labels_only", "Subtotal \xa3100.00\nVAT \xa320.00\n"],
  // A column heading reaches the first figure under it, and "Summe" says nothing there.
  [
    "a_column_heading_names_no_row",
    "Einzelpreis Summe\n1 Entwurf 1800,00 1800,00\nGesamtbetrag: 2750,00 EUR\n",
  ],
  // "Total Payable" names the remainder; "Total Charge" heads a column.
  [
    "total_payable_names_the_remainder",
    "Total Payable \xa3182.00\nService Total Charge\nCare \xa328.00 N/A \xa328.00\n",
  ],
  // A heading over an identifier is not the tax inside it.
  ["an_identifier_heading_is_not_tax", "Charges VAT ID\n$56,651.49 PT123\n"],
  // An accented label is its Latin-1 byte on both sides.
  ["an_accented_label_is_a_latin_1_byte", "Total TTC 15,00 EUR\nReste \xe0 payer 0,00\n"],
  // Neither side folds an accent, so an upper-case one matches no entry.
  ["an_upper_case_accent_does_not_fold", "NET \xc0 PAYER 10,00 EUR\nTotal 2,00\n"],
]

/** A Noir byte-array literal, wrapped so a long body does not become one unreadable line. */
function bytes(body: string): string {
  const out: string[] = []
  for (let i = 0; i < body.length; i += 16) {
    out.push(`    ${[...body.slice(i, i + 16)].map((c) => c.charCodeAt(0)).join(", ")},`)
  }
  return out.join("\n")
}

function generate(): string {
  const cases = CORPUS.map(([name, body]) => {
    const found = candidates(body)
    const pick = classify(body)
    if (!pick) throw new Error(`${name} has no pick, so it pins nothing`)
    return `
/// ${name.replace(/_/g, " ")}
///
/// The reference picks ${pick.currency} ${decimal(pick.cents)} by ${pick.margin} over ${
      found.length
    }.
global ${name.toUpperCase()}: [u8; ${body.length}] = [
${bytes(body)}
];

#[test]
unconstrained fn ${name}() {
    let p = pick(body_of(${name.toUpperCase()}), [${found.map((c) => c.offset).join(", ")}]);
    assert_eq(p.amount, ${pick.cents});
    assert_eq(p.currency, ${CODE[pick.currency]});
    assert_eq(p.margin, ${pick.margin});
}`
  })

  return `//! Bodies the reference classifier scored, replayed here.
//!
//! GENERATED by \`classifyVectors.test.ts\` in @obsidion/mail-core. Do not edit: regenerate with
//! UPDATE_VECTORS=1 and commit the result. A weight or label change that is not carried across
//! shows up as a failure here, with the reference's own answer in the assertion.
//!
//! Bodies are bytes rather than string literals because the circuit reads \`£\` as 0xa3 and a Noir
//! literal would carry the two UTF-8 bytes instead, which is a different body.

use crate::BODY_MAX_LEN;
use crate::classify::{classify, ClassifyWitness, Picked, WEIGHTS};
use poseidon::poseidon2::Poseidon2;

fn body_of<let N: u32>(source: [u8; N]) -> BoundedVec<u8, BODY_MAX_LEN> {
    let mut all: [u8; BODY_MAX_LEN] = [0; BODY_MAX_LEN];
    for i in 0..N {
        all[i] = source[i];
    }
    BoundedVec::from_parts(all, N)
}

fn pick<let N: u32>(body: BoundedVec<u8, BODY_MAX_LEN>, offsets: [u32; N]) -> Picked {
    let mut packed: [Field; 6] = [0; 6];
    for i in 0..6 {
        packed[i] = WEIGHTS[i] as Field;
    }
    classify(
        body,
        ClassifyWitness {
            candidate_offsets: BoundedVec::from_array(offsets),
            weights_hash: Poseidon2::hash(packed, 6),
        },
    )
}
${cases.join("\n")}
`
}

/**
 * The source with its layout dropped: `nargo fmt` refills these arrays at its own width and puts a
 * trailing comma on a call it breaks across lines, and neither is a token.
 */
const tokens = (source: string): string => source.replace(/,\s*([)\]])/g, "$1").replace(/\s+/g, "")

// The committed file is what the reference produces, and the circuit's own `nargo test` replays it.
describe("the vectors the circuit replays", () => {
  it("is what the reference produces today", () => {
    const wanted = generate()
    if (process.env.UPDATE_VECTORS) writeFileSync(VECTORS, wanted)
    expect(tokens(readFileSync(VECTORS, "utf8"))).toBe(tokens(wanted))
  })
})
