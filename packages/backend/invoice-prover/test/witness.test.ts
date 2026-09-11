/**
 * The witness, against the values the corpus recorded independently.
 *
 * Every field the circuit reads is checked here against a number produced by something other than
 * this package: the signature limbs and the key limbs against the generator's, the body against the
 * `bh=` the signer computed, the anchors against the bytes they claim to point at. A witness that
 * agrees with all of them is one the circuit can be handed.
 */

import { describe, expect, it, afterEach } from "vitest"
import { createHash } from "node:crypto"

import { buildWitness } from "../src/witness/build.js"
import { HEADER_MAX_LEN, MAX_CANDIDATES, SIGNED_MAX_LEN, WEIGHTS } from "../src/witness/circuit.js"
import { SHA256_IV } from "../src/witness/body.js"
import { scanWindow, weightsHash } from "../src/witness/candidates.js"
import { barrettReduction, parseDkimPublicKey, toLimbs } from "../src/witness/limbs.js"
import { candidates, poseidon2 } from "../src/witness/oracle.js"
import { withCorpusDns, type CorpusDns } from "./harness/dns.js"
import { allVectors, headerBlock, messageBytes, vector } from "./harness/vectors.js"

let dns: CorpusDns | null = null

afterEach(() => {
  dns?.restore()
  dns = null
})

const NOW = 1_775_600_000

describe("buildWitness", () => {
  it("matches the generator on limbs, body hash and anchors for the invoice vector", async () => {
    dns = withCorpusDns()
    const v = vector("invoice-nine-figures")
    const record = v.signatures[0]!
    const witness = await buildWitness(messageBytes(v), NOW, dns.resolveKey)

    expect(witness.dkim.signature).toEqual(record.signatureLimbs)
    expect(witness.dkim.pubkey.modulus).toEqual(v.publicKey.modulusLimbs)
    expect(witness.dkim.pubkey.redc).toEqual(v.publicKey.redcLimbs)

    expect(witness.body.prefixBlocks).toBe(0)
    expect(witness.body.prefixState).toEqual([...SHA256_IV])
    expect(witness.body.tail.toString("base64")).toBe(record.canonicalBody)
    expect(createHash("sha256").update(witness.body.tail).digest("base64")).toBe(record.bodyHash)

    const header = witness.dkim.header.toString("latin1")
    expect(header).toBe(Buffer.from(record.signedHeaders, "base64").toString("latin1"))

    const a = witness.dkim.anchors
    expect(header.slice(a.sdid.index, a.sdid.index + a.sdid.length)).toBe(record.signingDomain)
    expect(header.slice(a.fromDomain.index, a.fromDomain.index + a.fromDomain.length)).toBe(
      v.fromDomain,
    )
    expect(header.slice(a.bodyHashIndex, a.bodyHashIndex + record.bodyHash.length)).toBe(
      record.bodyHash,
    )
    expect(header.slice(a.dkimField.index, a.dkimField.index + a.dkimField.length)).toMatch(
      /^dkim-signature:/,
    )
    expect(header.slice(a.fromField.index, a.fromField.index + a.fromField.length)).toMatch(
      /^from:/,
    )
    // No x= tag on this signature, so nothing to expire against.
    expect(a.expiry).toBe(0)
  })

  it("carries the classifier's whole candidate set, in document order", async () => {
    dns = withCorpusDns()
    const v = vector("invoice-nine-figures")
    const witness = await buildWitness(messageBytes(v), NOW, dns.resolveKey)

    const offsets = witness.classify.candidateOffsets
    expect(offsets.length).toBe(v.classify!.candidates)
    expect(offsets).toEqual([...offsets].sort((x, y) => x - y))
    expect(new Set(offsets).size).toBe(offsets.length)

    // The set is a compaction of the reference's own scan, not a selection from it. Checked
    // against the reference rather than against a pattern restated here: a figure the reference
    // admits and this list omits is one a prover chose to leave out. Over the scan window, which
    // is the text part the circuit scopes to and not the body around it.
    const window = scanWindow(witness.body.tail, headerBlock(v))
    expect(offsets).toEqual(candidates(window).map((c) => c.offset))
  })

  it("binds the compiled-in weights", async () => {
    dns = withCorpusDns()
    const v = vector("invoice-nine-figures")
    const witness = await buildWitness(messageBytes(v), NOW, dns.resolveKey)
    expect(witness.classify.weightsHash).toBe(poseidon2(WEIGHTS.map((w) => BigInt(w))))
    expect(witness.classify.weightsHash).toBe(weightsHash())
  })

  it("stays inside every bound the circuit declares, for every passing vector", async () => {
    dns = withCorpusDns()
    const passing = allVectors().filter((v) => v.oracle.ok)
    expect(passing.length).toBeGreaterThanOrEqual(7)

    let built = 0
    for (const v of passing) {
      const witness = await buildWitness(messageBytes(v), NOW, dns.resolveKey).catch(
        (err: Error) => err,
      )
      // Only the invoice vector is a multipart carrying a payable total. The rest are header
      // canonicalisation cases with plain bodies: the circuit scopes its scan to a text part cut on
      // a signed boundary, so a body declaring none is refused before a figure is even looked for.
      if (witness instanceof Error) {
        expect(witness.message, v.name).toMatch(
          /currency figure|payable total|ambiguous|MIME boundary|text part/,
        )
        continue
      }
      built++
      expect(witness.dkim.header.length, v.name).toBeLessThanOrEqual(HEADER_MAX_LEN)
      expect(witness.body.tail.length, v.name).toBeLessThanOrEqual(SIGNED_MAX_LEN)
      expect(witness.classify.candidateOffsets.length, v.name).toBeLessThanOrEqual(MAX_CANDIDATES)
      expect(witness.dkim.signature.length, v.name).toBe(18)
      expect(witness.dkim.pubkey.modulus.length, v.name).toBe(18)
    }
    expect(built).toBeGreaterThanOrEqual(1)
  })
})

describe("limbs", () => {
  it("uses the v0.10.0 Barrett overflow term the fixtures were regenerated for", () => {
    const v = vector("invoice-nine-figures")
    const { modulus } = parseDkimPublicKey(v.publicKey.spki)
    expect(toLimbs(modulus)).toEqual(v.publicKey.modulusLimbs)
    expect(toLimbs(barrettReduction(modulus))).toEqual(v.publicKey.redcLimbs)

    // The stale s=4 parameter makes the modular multiply unsatisfiable rather than wrong, so it
    // must not silently match.
    const stale = (1n << (2n * 2048n + 4n)) / modulus
    expect(toLimbs(stale)).not.toEqual(v.publicKey.redcLimbs)
  })
})
