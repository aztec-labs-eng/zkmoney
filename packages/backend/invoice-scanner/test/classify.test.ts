/**
 * The invoice reference, as suppliers actually write it.
 *
 * The circuit lane found this dropping "Invoice No: TC-2026-04417" - the commonest form on a real
 * invoice - because the pattern required an alphanumeric straight after `no` and met a colon. The
 * reference is what a payee reconciles a payment against, so a miss here is a payment they cannot
 * match, and it is hashed into the commitment either way.
 */
import { describe, expect, it } from "vitest"

import { reference } from "../src/mailcore/classify.js"

describe("reading an invoice reference", () => {
  it.each([
    ["Invoice No: TC-2026-04417", "TC-2026-04417"],
    ["Invoice no. TC-2026-04417", "TC-2026-04417"],
    ["Invoice Number TC-2026-04417", "TC-2026-04417"],
    ["Invoice #TC-2026-04417", "TC-2026-04417"],
    ["Invoice: TC-2026-04417", "TC-2026-04417"],
    ["Invoice reference: AB-99123", "AB-99123"],
    ["Your receipt no: R/2026/0041", "R/2026/0041"],
  ])("reads %s", (subject, expected) => {
    expect(reference(subject)).toBe(expected)
  })

  // A reference is a label plus an identifier. Prose about an invoice is neither.
  it.each([
    "your invoice is ready",
    "Invoice total 1,234.56",
    "Please find attached",
    "Invoice No: table",
  ])("reads nothing from %s", (subject) => {
    expect(reference(subject)).toBeNull()
  })

  it("reads nothing from an empty or absent subject", () => {
    expect(reference(null)).toBeNull()
    expect(reference("")).toBeNull()
  })
})
