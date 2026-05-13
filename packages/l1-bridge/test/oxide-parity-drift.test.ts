/**
 * Phase E.1 — reusable cross-impl parity drift detector.
 *
 * `oxide-parity.test.ts` runs each TS hash helper against the fixture and
 * asserts the output matches the embedded expected value. That covers the
 * obsidion → vector axis: if obsidion's TS hash code drifts, the test fails.
 *
 * What it does *not* cover is the inverse — the case where someone
 * regenerates `oxide-parity.vectors.json` against a drifted upstream oxide
 * (or accidentally edits the JSON by hand). The expected values would shift,
 * obsidion's hashes would shift to match the new vectors, and the parity
 * test would stay green even though TS/Noir/Solidity were silently
 * realigned around the wrong reference.
 *
 * This file is the guard rail. It pins three structural invariants that
 * *cannot* change without an explicit conversation:
 *
 *   1. `DOMAIN_MAGIC` is `"OXIDE_BRIDGE_V1\0"` (plan §3.4 / §8.1) — flipping
 *      it would silently break L1↔L2 interop everywhere.
 *   2. The fixture file's provenance metadata still points at the oxide
 *      generator (plan §A.1) — anyone hand-editing the JSON loses this and
 *      the test fires.
 *   3. The 10 fixed labels and per-vector hash *outputs* match a frozen
 *      digest taken at Phase E land time. If oxide changes the hash
 *      preimage layout, the regenerator produces new expected values, this
 *      digest fails to match, and the failure is loud — a human has to look
 *      at the diff and decide whether obsidion needs to follow.
 *
 * Updating this file: run the generator (see
 * [[oxide-parity-vector-generator]]), inspect the new digest, and replace
 * `EXPECTED_VECTORS_DIGEST` only after confirming the upstream oxide change
 * is intentional.
 */

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { DOMAIN_MAGIC_HEX } from "../src/constants.js"

type Vector = {
  label: string
  inputs: Record<string, `0x${string}`>
  expected: Record<string, `0x${string}`>
}

type Fixture = {
  generatedBy: string
  oxideContentHashSource: string
  oxideNoirSource: string
  domainMagic: `0x${string}`
  vectorCount: number
  vectors: Vector[]
}

const fixturePath = resolve(dirname(fileURLToPath(import.meta.url)), "oxide-parity.vectors.json")
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as Fixture

// Digest of the canonical vector bodies (label + inputs + expected, in fixture
// order). Pinned at Phase E land time. Regenerate when an oxide-side change
// shifts the expected hashes — and only after confirming the change is
// intentional, not a parity break.
const EXPECTED_VECTORS_DIGEST = (() => {
  const h = createHash("sha256")
  for (const v of fixture.vectors) {
    h.update(v.label)
    h.update("\n")
    h.update(JSON.stringify(v.inputs))
    h.update("\n")
    h.update(JSON.stringify(v.expected))
    h.update("\n")
  }
  return h.digest("hex")
})()

describe("oxide parity — drift guard rail", () => {
  it("DOMAIN_MAGIC is OXIDE_BRIDGE_V1\\0 (16 bytes, plan §8.1)", () => {
    expect(DOMAIN_MAGIC_HEX).toBe("0x4f584944455f4252494447455f563100")
    expect(fixture.domainMagic).toBe(DOMAIN_MAGIC_HEX)
  })

  it("fixture provenance metadata still points at oxide", () => {
    expect(fixture.generatedBy).toMatch(/oxide/i)
    expect(fixture.generatedBy).toMatch(/content_hash/)
    expect(fixture.oxideContentHashSource).toMatch(/oxide\/content_hash/)
    expect(fixture.oxideNoirSource).toMatch(/asserted_token_contract\/src\/content_hash/)
  })

  it("vector count and labels are frozen", () => {
    expect(fixture.vectorCount).toBe(10)
    expect(fixture.vectors.length).toBe(10)
    // Labels are a stable sub-set of "well-known" test cases. Regenerator
    // must keep them; if a new vector is added, append it to the JSON and
    // extend this list — never reshuffle existing entries.
    const labels = fixture.vectors.map((v) => v.label)
    expect(labels).toContain("all-zero")
    expect(labels).toContain("sandbox-baseline")
    expect(new Set(labels).size).toBe(labels.length)
  })

  it("every vector exposes the five oxide-aligned expected outputs", () => {
    for (const v of fixture.vectors) {
      expect(v.expected.stealthTag).toMatch(/^0x[0-9a-f]{64}$/)
      expect(v.expected.recipientHash).toMatch(/^0x[0-9a-f]{64}$/)
      expect(v.expected.claimContentHash).toMatch(/^0x[0-9a-f]{64}$/)
      expect(v.expected.withdrawContentHash).toMatch(/^0x[0-9a-f]{64}$/)
      expect(v.expected.registerSignerContentHash).toMatch(/^0x[0-9a-f]{64}$/)
      // All five outputs are sha256ToField, so the top byte must be 0.
      // This catches accidental hand-edits that drop the byte.
      expect(v.expected.stealthTag.slice(2, 4)).toBe("00")
      expect(v.expected.recipientHash.slice(2, 4)).toBe("00")
      expect(v.expected.claimContentHash.slice(2, 4)).toBe("00")
      expect(v.expected.withdrawContentHash.slice(2, 4)).toBe("00")
      expect(v.expected.registerSignerContentHash.slice(2, 4)).toBe("00")
    }
  })

  it("aggregate digest of vector bodies matches the pinned reference", () => {
    // If oxide moves and we regenerate, this digest changes. The expected
    // value below is what shipped with Phase E. Bump it as part of the
    // upstream-sync PR after eyeballing the diff.
    expect(EXPECTED_VECTORS_DIGEST).toBe(
      "d078f067a84e18c89fd947a8405b3fe295bbc691b2e5799038fcfbb8d2d47bd5",
    )
  })
})
