/**
 * `sender.ts` against the circuits and the service. `payeeDomainHash` must be the scanner's
 * `payeeField` and `invoice_dkim::payee_field`, both pinned to the same vector, and `findSender`
 * must point where `invoice_leaf_lib::sender` accepts a pointer and nowhere else.
 */

import { describe, expect, it } from "vitest"

import { foldClaims, fromPublicInputs } from "./claim"
import { CLAIM_FIELDS, HALO_BACK } from "./constants"
import { toField, ZERO_FIELD } from "./field"
import { findSender, payeeDomainHash, senderDomainOf } from "./sender"

/** `payCommitment.test.ts` and `invoice_dkim`'s `payee_field_is_the_commitment_payee`. */
const NORDWIND_PAYEE = 0x29269dc3b68bd3509a4990c461065818195fd93d021980de0efee07afb30d8b0n

const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0))

/** `text` at the chunk's first byte, a window's worth of spaces around it. */
function window(text: string): Uint8Array {
  const out = new Uint8Array(HALO_BACK + 512).fill(0x20)
  out.set(latin1(text), HALO_BACK)
  return out
}

describe("payeeDomainHash", () => {
  it("is the payment commitment's payee field", () => {
    expect(payeeDomainHash("nordwind.example")).toBe(NORDWIND_PAYEE)
  })

  it("lowercases, as the circuit does", () => {
    expect(payeeDomainHash("Nordwind.EXAMPLE")).toBe(NORDWIND_PAYEE)
  })

  it("refuses what the circuit cannot bind", () => {
    expect(() => payeeDomainHash("")).toThrow()
    expect(() => payeeDomainHash("a".repeat(65))).toThrow()
    expect(() => payeeDomainHash("nord wind.example")).toThrow()
  })
})

describe("findSender", () => {
  const owned = HALO_BACK + 200

  it("points at the '@' before the From domain", () => {
    const w = window("Queries: billing@Nordwind.example\r\n")
    expect(findSender(w, owned, "nordwind.example")).toEqual({ at: HALO_BACK + 16, len: 16 })
  })

  it("passes over another domain's address", () => {
    const w = window("Bill to: ap@buyer.example\r\nFrom: billing@nordwind.example\r\n")
    const found = findSender(w, owned, "nordwind.example")!
    expect(String.fromCharCode(...w.subarray(found.at, found.at + 1 + found.len))).toBe(
      "@nordwind.example",
    )
  })

  it("does not take a longer name for the domain", () => {
    expect(findSender(window("x@nordwind.example.relay.example"), owned, "nordwind.example")).toBe(
      null,
    )
    expect(findSender(window("x@nordwind.examples"), owned, "nordwind.example")).toBe(null)
    expect(findSender(window("x@nordwind.exampleX"), owned, "nordwind.example")).toBe(null)
  })

  it("finds nothing in a relayed invoice that names only its supplier", () => {
    const w = window("Forwarded invoice from billing@nordwind.example\r\n")
    expect(findSender(w, owned, "relay.example")).toBe(null)
  })

  it("needs the '@' among the owned bytes", () => {
    const w = window("billing@nordwind.example")
    expect(findSender(w, HALO_BACK + 7, "nordwind.example")).toBe(null)
  })
})

describe("senderDomainOf", () => {
  it("reads the From domain the verifier reads", () => {
    const headers = "From: Nordwind Billing <billing@Nordwind.example>\r\nTo: ap@buyer.example"
    expect(senderDomainOf(headers)).toBe("nordwind.example")
  })

  it("names none for an ambiguous From", () => {
    expect(senderDomainOf("From: a@one.example, b@two.example\r\n")).toBe(null)
    expect(senderDomainOf("To: ap@buyer.example\r\n")).toBe(null)
  })
})

describe("foldClaims", () => {
  const zero = fromPublicInputs(new Array<string>(CLAIM_FIELDS).fill(ZERO_FIELD))
  const left = { ...zero, chunkCount: 1, byteLen: 64 }
  const right = { ...zero, firstIndex: 1, chunkCount: 1, startOffset: 64, byteLen: 10 }

  it("carries the first range's sender, as `invoice_claim::fold` does", () => {
    expect(foldClaims([left, { ...right, senderCommit: toField(9) }]).senderCommit).toBe(toField(9))
    expect(
      foldClaims([
        { ...left, senderCommit: toField(7) },
        { ...right, senderCommit: toField(9) },
      ]).senderCommit,
    ).toBe(toField(7))
  })
})
