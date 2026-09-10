/**
 * The leaves, proved for real against the compiled circuits.
 *
 * Node rather than a browser because it is twenty times faster to find a witness bug here; the
 * browser run that the memory ceiling is actually about lives in `test/browser/`.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { foldClaims } from "../../src/prove/tree/claim"
import {
  B64_CHUNK_BYTES,
  CHUNK_BYTES,
  KIND_BASE64,
  KIND_FINAL,
} from "../../src/prove/tree/constants"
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

/** A base64 run long enough for one base64 leaf, with text on both sides of it. */
function attachmentBody(): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  const head = CHUNK_BYTES
  const payload = B64_CHUNK_BYTES + 1024
  const out = new Uint8Array(head + payload + 200)
  for (let i = 0; i < head; i++) out[i] = 32 + ((i * 37) % 90)
  for (let i = 0; i < payload; i++) out[head + i] = alphabet.charCodeAt(i % 64)
  for (let i = 0; i < 200; i++) out[head + payload + i] = 32 + ((i * 37) % 90)
  return out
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

  it(
    "proves a base64 chunk, and joins it to the swept chunks either side",
    async () => {
      // The seam is the point: a base64 claim and a sweep claim fold under the same rules, and the
      // base64 one contributes no figure, no destination and no scanner advance.
      const port = await createNodePort((m) => console.log(m))
      try {
        const report = await proveLeaves(attachmentBody(), port, {})
        const kinds = report.leaves.map((leaf) => leaf.claim.kind)
        expect(kinds).toContain(KIND_BASE64)
        expect(kinds[kinds.length - 1]).toBe(KIND_FINAL)

        const b64 = report.leaves.find((leaf) => leaf.claim.kind === KIND_BASE64)!.claim
        expect(b64.candCount).toBe(0)
        expect(BigInt(b64.candChainOut)).toBe(BigInt(b64.candChainIn))
        expect(b64.refStateOut.map(BigInt)).toEqual(b64.refStateIn.map(BigInt))
        expect(b64.inflateBitOut).toBe(b64.inflateBitIn)
        expect(BigInt(b64.maxMinor)).toBe(0n)
        expect(BigInt(b64.dest.iban)).toBe(0n)
        expect(BigInt(b64.dest.sort)).toBe(0n)
        expect(BigInt(b64.dest.account)).toBe(0n)

        // `foldClaims` runs `fold`'s own rules over the mixed sequence, and the digest proves the
        // leaves hashed the body between them with nothing added or dropped.
        const whole = foldClaims(report.leaves.map((leaf) => leaf.claim))
        expect(whole.byteLen).toBe(attachmentBody().length)
        const [hi, lo] = packDigest(report.bodyDigest)
        expect(BigInt(whole.bodyDigest[0])).toBe(hi)
        expect(BigInt(whole.bodyDigest[1])).toBe(lo)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
