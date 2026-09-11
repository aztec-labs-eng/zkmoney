/**
 * The commitment, against the invoice this whole lane exists to pay: nordwind.example, DKIM pass with `d=`
 * aligned to the From domain, USD 312.40 parsed and NOT proven.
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
  signingDomain: "nordwind.example",
  selector: "s1",
  aligned: true,
  repair: { attempted: true, applied: null },
}

function nordwind(over: Partial<ScannedInvoice> = {}): ScannedInvoice {
  return {
    gmailMessageId: "msg-nordwind-0142",
    gmailThreadId: "thread-nordwind",
    receivedAt: new Date("2026-02-14T10:04:00.000Z"),
    subject: "Invoice NW-2026-0142",
    fromAddress: "billing@nordwind.example",
    dkim: ALIGNED_PASS,
    extraction: {
      payeeDomain: "nordwind.example",
      amount: { value: "312.40", currency: "USD", margin: 3.1, candidates: 5 },
      reference: "NW-2026-0142",
      dueDate: null,
      payout: null,
    },
    ...over,
  }
}

const PARSED = parsedAmount(nordwind().extraction.amount!)
const SALT = "0x0000000000000000000000000000000000000000000000000000000000000007" as const

describe("commitment", () => {
  it("is the same field element for the same inputs", () => {
    const a = buildCommitment(requireAlignedInvoice(nordwind()), PARSED, SALT)
    const b = buildCommitment(requireAlignedInvoice(nordwind()), PARSED, SALT)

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
    const c = buildCommitment(requireAlignedInvoice(nordwind()), PARSED, SALT)

    expect(c.payee).toBe("0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0")
    expect(c.invoice).toBe("0x185527bc26e60c4554006f0697ccd662fae3a087f59bb4857d3cee874da8d63c")
    expect(c.commitment).toBe("0x0e535c604979308b98ec13b029dc5354fc8e2acfeefc9069da1dbaa3d47d9fbe")
  })

  it("is a different field element under a different salt", () => {
    const invoice = requireAlignedInvoice(nordwind())
    const a = buildCommitment(invoice, PARSED, SALT)
    const b = buildCommitment(invoice, PARSED, randomSalt())

    expect(b.commitment).not.toBe(a.commitment)
    // Only the salt moved: the two halves of the preimage are untouched.
    expect(b.payee).toBe(a.payee)
    expect(b.invoice).toBe(a.invoice)
    expect(verifyCommitment(b)).toBe(true)
  })

  it("cannot be built for an unaligned or unverified invoice", () => {
    const unaligned = nordwind({ dkim: { ...ALIGNED_PASS, aligned: false } })
    const failed = nordwind({
      dkim: {
        status: "fail",
        signingDomain: "nordwind.example",
        reason: "body hash did not verify",
        repair: { attempted: true, applied: null },
      },
    })
    const absent = nordwind({ dkim: { status: "absent" } })
    const nameless = nordwind({ extraction: { ...nordwind().extraction, payeeDomain: "" } })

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
    const invoice = requireAlignedInvoice(nordwind())
    const parsed = buildCommitment(invoice, PARSED, SALT)
    const proven = buildCommitment(
      invoice,
      provenAmount({ value: "312.40", currency: "USD", proofReference: "proof-1" }),
      SALT,
    )

    expect(proven.commitment).not.toBe(parsed.commitment)
    expect(proven.invoice).not.toBe(parsed.invoice)
    expect(parsed.preimage.amount.evidence).toBe("parsed")
  })

  it("commits no figure at all when there is no evidence", () => {
    const invoice = requireAlignedInvoice(nordwind())
    const none = buildCommitment(invoice, noAmount(), SALT)

    expect(none.preimage.amount).toEqual({ evidence: "none", value: null, currency: null })
    expect(none.invoice).not.toBe(buildCommitment(invoice, PARSED, SALT).invoice)
  })

  it("separates the payee hash from the invoice hash", () => {
    const c = buildCommitment(requireAlignedInvoice(nordwind()), PARSED, SALT)
    expect(c.payee).not.toBe(c.invoice)
    expect(c.commitment).not.toBe(c.payee)
  })

  it("moves when the payee domain moves", () => {
    const other = nordwind({
      dkim: { ...ALIGNED_PASS, signingDomain: "nordwinda.com" },
      extraction: { ...nordwind().extraction, payeeDomain: "nordwinda.com" },
    })
    const a = buildCommitment(requireAlignedInvoice(nordwind()), PARSED, SALT)
    const b = buildCommitment(requireAlignedInvoice(other), PARSED, SALT)

    expect(b.payee).not.toBe(a.payee)
    expect(b.commitment).not.toBe(a.commitment)
  })

  it("fails verification when the preimage is edited under the hash", () => {
    const c = buildCommitment(requireAlignedInvoice(nordwind()), PARSED, SALT)
    const tampered = {
      ...c,
      preimage: { ...c.preimage, amount: { ...c.preimage.amount, evidence: "proven" as const } },
    }
    expect(verifyCommitment(tampered as typeof c)).toBe(false)
  })
})
