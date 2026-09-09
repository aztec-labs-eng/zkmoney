/**
 * The tree, proved for real against the compiled circuits.
 *
 * Node rather than a browser because it is twenty times faster to find a witness bug here; the
 * browser run that the memory ceiling is actually about lives in `test/browser/`.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { CHUNK_BYTES } from "../../src/prove/tree/constants"
import { proveTree } from "../../src/prove/tree/orchestrate"
import { packDigest } from "../../src/prove/tree/sha256"

const MINUTES = 60_000

/** An ordinary body of `chunks` chunks: full ones and a short tail, with nothing special anywhere. */
function body(chunks: number, tail = 100): Uint8Array {
  return Uint8Array.from(
    { length: CHUNK_BYTES * (chunks - 1) + tail },
    (_, i) => 32 + ((i * 37) % 90),
  )
}

describe("proveTree", () => {
  it(
    "proves two leaves and folds them",
    async () => {
      const port = await createNodePort((m) => console.log(m))
      try {
        const report = await proveTree(body(2), port, {
          onProgress: (p) => console.log(`  ${p.done}/${p.total} ${p.stage} ${p.label} ${p.ms}ms`),
        })
        console.log(JSON.stringify(report.timings, null, 2))
        expect(report.top.claim.chunkCount).toBe(2)
        expect(report.top.claim.byteLen).toBe(CHUNK_BYTES + 100)
        expect(report.top.claim.isFinal).toBe(true)
        expect(report.top.claim.startOffset).toBe(0)
        expect(report.top.claim.firstIndex).toBe(0)
        // The tree hashed the body and nothing else. `proveTree` asserts this too; asserting it
        // here as well is what makes the reference SHA-256 part of the test rather than part of
        // the code under test.
        const [hi, lo] = packDigest(report.bodyDigest)
        expect(BigInt(report.top.claim.bodyDigest[0])).toBe(hi)
        expect(BigInt(report.top.claim.bodyDigest[1])).toBe(lo)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )

  it(
    "proves a body of one chunk with no fold at all",
    async () => {
      // A short body is a single final leaf. `fold` never runs, and the root cannot tell the
      // difference — which is what makes the tree's shape the prover's business and nobody else's.
      const port = await createNodePort()
      try {
        const report = await proveTree(body(1, 900), port, {})
        expect(report.plan.tasks).toHaveLength(1)
        expect(report.top.claim.chunkCount).toBe(1)
        expect(report.top.claim.isFinal).toBe(true)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
