/**
 * The margin gate, and the units both sides count in.
 *
 * `classifyWitness` refuses a body the circuit would reject, so its threshold has to be the
 * circuit's and its measurement has to be the reference classifier's. Both are hundredths. Scaling
 * one of them again is silent — the gate keeps compiling, keeps running, and stops refusing
 * anything — so the scale is asserted rather than left to a reader.
 */

import { describe, expect, it } from "vitest"

import { MIN_MARGIN as CIRCUIT_MIN_MARGIN } from "../src/witness/circuit.js"
import { ambiguous, classify, MIN_MARGIN as REFERENCE_MIN_MARGIN } from "@obsidion/mail-core/node"
import { classifyWitness } from "../src/witness/candidates.js"

/** A multipart envelope, because `classifyWitness` scans the text part `zkEmail::part` scopes to. */
const HEADERS = 'content-type: multipart/mixed; boundary="=_Part_margin_gate"'
const part = (text: string): Buffer =>
  Buffer.from(
    `--=_Part_margin_gate\r\nContent-Type: text/plain\r\n\r\n${text}--=_Part_margin_gate--\r\n`,
    "latin1",
  )

describe("the margin gate", () => {
  it("counts the same units the reference does", () => {
    expect(CIRCUIT_MIN_MARGIN).toBe(REFERENCE_MIN_MARGIN)
  })

  it("agrees with the reference on a body it accepts", () => {
    const text = "Subtotal \xa3634.00\nTotal Tax \xa3126.80\nTotal due \xa3760.80\n"
    const picked = classify(text)!
    expect(ambiguous(picked)).toBe(false)
    expect(classifyWitness(part(text), HEADERS).candidateOffsets).toHaveLength(3)
  })

  it("refuses a body that declares no MIME boundary, which the circuit cannot scope", () => {
    expect(() => classifyWitness(part("Total due \xa3760.80\n"), "content-type: text/plain")).toThrow(
      /no MIME boundary/,
    )
  })

  it("refuses a body carrying no figure at all", () => {
    expect(() => classifyWitness(part("Nothing payable here.\n"), HEADERS)).toThrow(
      /no currency figure/,
    )
  })
})
