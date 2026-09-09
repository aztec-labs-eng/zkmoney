/**
 * The boundary rule, proved rather than argued.
 *
 * `invoice_claim::boundary` claims that a currency figure is owned by the chunk holding its FIRST
 * byte, that the owning chunk reads far enough past its own end to see all of it, and that the
 * neighbour never counts it again. That is the load-bearing property of the whole split — a figure
 * that falls into the crack between two chunks lets a prover report a smaller total as maximal —
 * and it is testable end to end now that the sweep is real.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { foldClaims } from "../../src/prove/tree/claim"
import { CHUNK_BYTES } from "../../src/prove/tree/constants"
import { proveLeaves } from "../../src/prove/tree/orchestrate"

const MINUTES = 60_000

/** Filler the classifier finds nothing in, so every candidate in a body is one this test placed. */
const FILLER = "x".charCodeAt(0)

/** `classify.nr`'s `SYM_GBP`. The classifier reads bytes, so a pound sign is one byte and not two. */
const POUND = 0xa3

/** A two-chunk body carrying one figure — `£1,234,567.89` — whose first byte lands at `at`. */
function bodyWithFigure(at: number, length = CHUNK_BYTES + 200): Uint8Array {
  const body = new Uint8Array(length).fill(FILLER)
  const figure = [POUND, ...Array.from("1,234,567.89", (c) => c.charCodeAt(0))]
  figure.forEach((byte, i) => {
    body[at + i] = byte
  })
  return body
}

describe("a figure straddling a chunk boundary", () => {
  it(
    "is seen whole by the chunk that owns its first byte, and counted once",
    async () => {
      // The figure is 13 bytes. Starting 6 before the edge puts its first byte in chunk 0 and its
      // last seven in chunk 1 — the case a leaf reading only its own bytes would truncate into the
      // different, smaller, still-valid `£1,234.56`, per `amount_in`'s documented backtrack.
      const port = await createNodePort()
      try {
        const report = await proveLeaves(bodyWithFigure(CHUNK_BYTES - 6), port, {})
        expect(report.leaves.map((leaf) => leaf.claim.candCount)).toEqual([1, 0])
        const whole = foldClaims(report.leaves.map((leaf) => leaf.claim))
        expect(whole.candCount).toBe(1)
        // The figure is worth more than the truncation a leaf without a halo would have matched.
        expect(BigInt(whole.maxMinor)).toBe(123456789n)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )

  it(
    "is the same claim wherever the boundary falls",
    async () => {
      // Boundary placement is free for the prover, so a free move must change nothing a verifier
      // sees. The same figure well inside chunk 1 must produce the same value and the same total
      // count as the straddling one above.
      const port = await createNodePort()
      try {
        const report = await proveLeaves(bodyWithFigure(CHUNK_BYTES + 80), port, {})
        expect(report.leaves.map((leaf) => leaf.claim.candCount)).toEqual([0, 1])
        const whole = foldClaims(report.leaves.map((leaf) => leaf.claim))
        expect(whole.candCount).toBe(1)
        expect(BigInt(whole.maxMinor)).toBe(123456789n)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
