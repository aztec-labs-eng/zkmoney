/**
 * The leaves, proved for real against the compiled circuits.
 *
 * Node rather than a browser because it is twenty times faster to find a witness bug here; the
 * browser run that the memory ceiling is actually about lives in `test/browser/`.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { foldClaims } from "../../src/prove/tree/claim"
import { CHUNK_BYTES, KIND_FINAL } from "../../src/prove/tree/constants"
import { proveLeaves } from "../../src/prove/tree/orchestrate"
import { packDigest } from "../../src/prove/tree/sha256"

const MINUTES = 60_000

/** An ordinary body of `chunks` chunks: full ones and a short tail, with nothing special anywhere. */
function body(chunks: number, tail = 100): Uint8Array {
  return Uint8Array.from(
    { length: CHUNK_BYTES * (chunks - 1) + tail },
    (_, i) => 32 + ((i * 37) % 90),
  )
}

describe("proveLeaves", () => {
  it(
    "proves two leaves that join",
    async () => {
      const port = await createNodePort((m) => console.log(m))
      try {
        const report = await proveLeaves(body(2), port, {
          onProgress: (p) => console.log(`  ${p.done}/${p.total} ${p.stage} ${p.label} ${p.ms}ms`),
        })
        console.log(JSON.stringify(report.timings, null, 2))
        expect(report.leaves).toHaveLength(2)
        const whole = foldClaims(report.leaves.map((leaf) => leaf.claim))
        expect(whole.chunkCount).toBe(2)
        expect(whole.byteLen).toBe(CHUNK_BYTES + 100)
        expect(whole.kind).toBe(KIND_FINAL)
        expect(whole.startOffset).toBe(0)
        expect(whole.firstIndex).toBe(0)
        // The leaves hashed the body and nothing else. `proveLeaves` asserts this too; asserting it
        // here as well is what makes the reference SHA-256 part of the test rather than part of the
        // code under test.
        const [hi, lo] = packDigest(report.bodyDigest)
        expect(BigInt(whole.bodyDigest[0])).toBe(hi)
        expect(BigInt(whole.bodyDigest[1])).toBe(lo)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )

  it(
    "proves a body of one chunk with no join at all",
    async () => {
      // A short body is a single final leaf. `fold` never runs, and the escrow cannot tell the
      // difference — which is what makes the split the prover's business and nobody else's.
      const port = await createNodePort()
      try {
        const report = await proveLeaves(body(1, 900), port, {})
        expect(report.leaves).toHaveLength(1)
        expect(report.leaves[0].claim.chunkCount).toBe(1)
        expect(report.leaves[0].claim.kind).toBe(KIND_FINAL)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
