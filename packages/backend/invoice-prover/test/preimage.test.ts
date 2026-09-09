/**
 * The preimage assembler against the corpus, byte for byte.
 *
 * The vectors were signed by an implementation of RFC 6376 that shares no code with the reference
 * verifier, and each records the exact RSA preimage the signer ran. Reproducing all of them is the
 * whole check: bottom-up consumption, absent names contributing nothing, folded values, both
 * canonicalisations, and `b=` emptied on the right field. The two rules that reported zero passes
 * on real mail before they were fixed get their own named cases, because a byte-equality suite that
 * happens to pass tells you nothing about which rule it was testing.
 */

import { describe, expect, it } from "vitest"

import { parseDkimPublicKey } from "../src/witness/limbs.js"
import { signedPreimage, verifySignature } from "../src/witness/preimage.js"
import { signatures, split } from "../src/witness/oracle.js"
import { allVectors, headerBlock, messageBytes, vector } from "./harness/vectors.js"

/** The reference reads tags off the UNFOLDED block and signs over the folded one. So does this. */
const sigsOf = (v: { message: string }) => signatures(split(messageBytes(v as never))!.headers)

const preimageOf = (name: string, index = 0) => {
  const v = vector(name)
  const sigs = sigsOf(v)
  return { v, sig: sigs[index]!, preimage: signedPreimage(headerBlock(v), sigs[index]!, index) }
}

describe("signedPreimage", () => {
  it("reproduces every preimage the independent signer produced", () => {
    const checked: string[] = []
    for (const v of allVectors()) {
      const sigs = sigsOf(v)
      expect(sigs.length, `${v.name}: signature count`).toBe(v.signatures.length)
      for (const record of v.signatures) {
        const built = signedPreimage(headerBlock(v), sigs[record.index]!, record.index)
        expect(built.bytes.toString("latin1"), `${v.name}[${record.index}]`).toBe(
          Buffer.from(record.signedHeaders, "base64").toString("latin1"),
        )
        checked.push(`${v.name}[${record.index}]`)
      }
    }
    // The corpus is meant to cover ten cases; a silently shrinking one would pass vacuously.
    expect(checked.length).toBeGreaterThanOrEqual(11)
  })

  it("verifies under the signer's published key", () => {
    for (const v of allVectors()) {
      const key = parseDkimPublicKey(v.publicKey.spki)
      const sigs = sigsOf(v)
      for (const record of v.signatures) {
        const built = signedPreimage(headerBlock(v), sigs[record.index]!, record.index)
        expect(
          verifySignature(built.bytes, Buffer.from(record.signature, "base64"), key.pem),
          `${v.name}[${record.index}]`,
        ).toBe(true)
      }
    }
  })
})

describe("the two rules that cost fourteen verifications", () => {
  it("consumes a repeated header bottom-up, taking the LAST instance first", () => {
    const { v, preimage } = preimageOf("repeated-header-once-in-h")
    const text = preimage.bytes.toString("latin1")
    const received = text.match(/^received:.*$/m)![0]

    // The message carries two Received fields and h= names it once. The signed one is the LAST in
    // the message, which is the earlier hop.
    const delivered = headerBlock(v)
    const inMessage = [...delivered.matchAll(/^Received:(.*)$/gim)].map((m) => m[1]!.trim())
    expect(inMessage.length).toBe(2)
    expect(received).toBe(`received:${inMessage[1]}`)
    expect(received).not.toBe(`received:${inMessage[0]}`)
  })

  it("gives a name in h= with no instance left nothing at all, not an empty field", () => {
    const { v, sig, preimage } = preimageOf("absent-header-in-h")
    expect(sig.h.map((n) => n.toLowerCase())).toContain("reply-to")
    // The message carries no Reply-To field at all; only the h= tag names one.
    expect(headerBlock(v)).not.toMatch(/^reply-to:/im)

    expect(preimage.fields.map((f) => f.name)).not.toContain("reply-to")
    expect(preimage.bytes.toString("latin1")).not.toMatch(/^reply-to:/im)
  })

  it("empties b= on the signature being verified, not on the first DKIM-Signature", () => {
    const v = vector("two-signatures")
    const sigs = sigsOf(v)
    expect(sigs.length).toBe(2)

    for (const index of [0, 1]) {
      const built = signedPreimage(headerBlock(v), sigs[index]!, index)
      const self = built.fields[built.self]!
      // The emptied field is this signature's own: it carries this signature's bh=.
      expect(self.text).toContain(`bh=${sigs[index]!.bh}`)
      expect(self.text).not.toContain(`bh=${sigs[1 - index]!.bh}`)
      // ...and its b= value is gone while the tag stays.
      expect(self.text).toMatch(/[;\s]b=$/)
      expect(self.text).not.toContain(sigs[index]!.b.slice(0, 24))
    }
  })

  it("proves the second signature when the first fails on its body hash", () => {
    const v = vector("two-signatures")
    const key = parseDkimPublicKey(v.publicKey.spki)
    const sigs = sigsOf(v)

    // Both signatures are genuine over their own bodies; only one covers the delivered body, which
    // is what forces a verifier to fall through rather than stop at the first field.
    for (const index of [0, 1]) {
      const built = signedPreimage(headerBlock(v), sigs[index]!, index)
      expect(verifySignature(built.bytes, Buffer.from(sigs[index]!.b, "base64"), key.pem)).toBe(
        true,
      )
      // Swapping the emptied field is exactly the bug: the wrong preimage never verifies.
      const wrong = signedPreimage(headerBlock(v), sigs[index]!, 1 - index)
      expect(verifySignature(wrong.bytes, Buffer.from(sigs[index]!.b, "base64"), key.pem)).toBe(
        false,
      )
    }
  })
})
