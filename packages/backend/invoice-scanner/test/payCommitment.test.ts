/**
 * The commitment, against the invoice this whole lane exists to pay: figma.com, DKIM pass with `d=`
 * aligned to the From domain, USD 287.85 parsed and NOT proven.
 */

import { describe, expect, it } from "vitest"

import type { DkimVerdict, ScannedInvoice } from "../src/mailCore.js"
import {
  alignedInvoice,
  buildCommitment,
  type AlignedInvoice,
  fromFieldHex,
  noAmount,
  parsedAmount,
  provenAmount,
  randomSalt,
  requireAlignedInvoice,
  UnalignedInvoiceError,
  verifyCommitment,
} from "../src/pay/index.js"

const ALIGNED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "figma.com",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

function figma(over: Partial<ScannedInvoice> = {}): ScannedInvoice {
  return {
    gmailMessageId: "msg-figma-2025-08-08",
    gmailThreadId: "thread-figma",
    receivedAt: new Date("2025-08-08T10:04:00.000Z"),
    subject: "Receipt for subscription payment Aug 08, 2025",
    fromAddress: "billing@figma.com",
    dkim: ALIGNED_PASS,
    extraction: {
      payeeDomain: "figma.com",
      amount: { value: "287.85", currency: "USD", margin: 3.1, candidates: 5 },
      reference: "2025-08-08",
      dueDate: null,
      payout: null,
    },
    ...over,
  }
}

const PARSED = parsedAmount(figma().extraction.amount!)
const SALT = "0x0000000000000000000000000000000000000000000000000000000000000007" as const

describe("commitment", () => {
  it("is the same field element for the same inputs", () => {
    const a = buildCommitment(requireAlignedInvoice(figma()), PARSED, SALT)
    const b = buildCommitment(requireAlignedInvoice(figma()), PARSED, SALT)

    expect(a.commitment).toBe(b.commitment)
    expect(a.payee).toBe(b.payee)
    expect(a.invoice).toBe(b.invoice)
    expect(fromFieldHex(a.commitment)).toBeGreaterThan(0n)
    expect(verifyCommitment(a)).toBe(true)
  })

  // Pinned: four lanes and a circuit have to agree on these bytes. A change here is a migration.
  // Moved when commitment inputs began binding their byte length: without it a value and its
  // NUL-padded twin hashed alike, and one escrow could be opened by two different payees.
  it("hashes the target invoice to a fixed vector", () => {
    const c = buildCommitment(requireAlignedInvoice(figma()), PARSED, SALT)

    expect(c.payee).toBe("0x1183267c783aa937152c5212c4df8d32e7361e816abbedf23e494cac42f8ec04")
    expect(c.invoice).toBe("0x0b6c22c6618e907afd738bbe8dc9df0f5eccabb0c0b80fcd80ad79bf18962102")
    expect(c.commitment).toBe("0x2c98e7d35067c0f6f0c0d6db1a6457ce1488999bcac094897454c0ccf0a779cf")
  })

  it("is a different field element under a different salt", () => {
    const invoice = requireAlignedInvoice(figma())
    const a = buildCommitment(invoice, PARSED, SALT)
    const b = buildCommitment(invoice, PARSED, randomSalt())

    expect(b.commitment).not.toBe(a.commitment)
    // Only the salt moved: the two halves of the preimage are untouched.
    expect(b.payee).toBe(a.payee)
    expect(b.invoice).toBe(a.invoice)
    expect(verifyCommitment(b)).toBe(true)
  })

  it("cannot be built for an unaligned or unverified invoice", () => {
    const unaligned = figma({ dkim: { ...ALIGNED_PASS, aligned: false } })
    const failed = figma({
      dkim: {
        status: "fail",
        signingDomain: "figma.com",
        reason: "body hash did not verify",
        repair: { attempted: true, applied: null },
      },
    })
    const absent = figma({ dkim: { status: "absent" } })
    const nameless = figma({ extraction: { ...figma().extraction, payeeDomain: "" } })

    for (const invoice of [unaligned, failed, absent, nameless]) {
      expect(alignedInvoice(invoice)).toBeNull()
      expect(() => requireAlignedInvoice(invoice)).toThrow(UnalignedInvoiceError)
      // The cast is the only way to reach the builder at all: `AlignedInvoice` is unforgeable in
      // typed code, and a caller without types hits the same gate.
      expect(() => buildCommitment(invoice as unknown as AlignedInvoice, PARSED, SALT)).toThrow(
        UnalignedInvoiceError,
      )
    }
  })

  it("commits a parsed amount differently from the same figure proven", () => {
    const invoice = requireAlignedInvoice(figma())
    const parsed = buildCommitment(invoice, PARSED, SALT)
    const proven = buildCommitment(
      invoice,
      provenAmount({ value: "287.85", currency: "USD", proofReference: "proof-1" }),
      SALT,
    )

    expect(proven.commitment).not.toBe(parsed.commitment)
    expect(proven.invoice).not.toBe(parsed.invoice)
    expect(parsed.preimage.amount.evidence).toBe("parsed")
  })

  it("commits no figure at all when there is no evidence", () => {
    const invoice = requireAlignedInvoice(figma())
    const none = buildCommitment(invoice, noAmount(), SALT)

    expect(none.preimage.amount).toEqual({ evidence: "none", value: null, currency: null })
    expect(none.invoice).not.toBe(buildCommitment(invoice, PARSED, SALT).invoice)
  })

  it("separates the payee hash from the invoice hash", () => {
    const c = buildCommitment(requireAlignedInvoice(figma()), PARSED, SALT)
    expect(c.payee).not.toBe(c.invoice)
    expect(c.commitment).not.toBe(c.payee)
  })

  it("moves when the payee domain moves", () => {
    const other = figma({
      dkim: { ...ALIGNED_PASS, signingDomain: "figmaa.com" },
      extraction: { ...figma().extraction, payeeDomain: "figmaa.com" },
    })
    const a = buildCommitment(requireAlignedInvoice(figma()), PARSED, SALT)
    const b = buildCommitment(requireAlignedInvoice(other), PARSED, SALT)

    expect(b.payee).not.toBe(a.payee)
    expect(b.commitment).not.toBe(a.commitment)
  })

  it("fails verification when the preimage is edited under the hash", () => {
    const c = buildCommitment(requireAlignedInvoice(figma()), PARSED, SALT)
    const tampered = {
      ...c,
      preimage: { ...c.preimage, amount: { ...c.preimage.amount, evidence: "proven" as const } },
    }
    expect(verifyCommitment(tampered as typeof c)).toBe(false)
  })
})
