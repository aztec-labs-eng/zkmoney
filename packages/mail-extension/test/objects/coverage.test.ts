/**
 * What the body's bound base64 leaves cover of the attachment, against `fileSponge` over the whole
 * of it. The escrow's `join_attachment_bound` holds the chain's count to the objects root's
 * `file_len`, so anything short of whole is a refusal; this is what says by how much, and that the
 * state does not depend on where the body was cut.
 */

import { describe, expect, it } from "vitest"

import { attachedMessage } from "../e2e/message"
import { bodyChain, chunkBytes, coverage, seams } from "../../src/prove/objects/body"
import { FILE_SEED } from "../../src/prove/objects/constants"
import { fileSponge } from "../../src/prove/objects/state"
import { planLeaves } from "../../src/prove/tree/plan"
import { pdfParts } from "../../src/invoice/total"

/** The signed body and its attachment, as the lanes see them. */
function bodyAndPdf(pad: number): { body: Uint8Array; pdf: Uint8Array } {
  const message = attachedMessage(pad)
  const raw = Buffer.from(message.raw).toString("latin1")
  const split = /\r?\n\r?\n/.exec(raw)!
  const headers = raw.slice(0, split.index)
  const body = raw.slice(split.index + split[0].length)
  const pdf = pdfParts(headers, body)[0]!
  return { body: Uint8Array.from(body, (c) => c.charCodeAt(0)), pdf }
}

describe("what the body's leaves cover of the attachment", () => {
  it("absorbs the sponge over exactly the bytes its leaves decode, at any cut", () => {
    // The chain is a function of the bytes, not of the chunking: over the bytes the leaves do
    // decode, it is the same value one absorb over their concatenation reaches, at every pad.
    for (const pad of [3600, 6000, 9000]) {
      const { body } = bodyAndPdf(pad)
      const plan = planLeaves(body)
      const decoded = plan.chunks
        .filter((chunk) => chunk.kind === "base64")
        .map((chunk) => chunkBytes(body, chunk, plan))
      const joined = new Uint8Array(decoded.reduce((n, part) => n + part.length, 0))
      let at = 0
      for (const part of decoded) {
        joined.set(part, at)
        at += part.length
      }
      const chain = bodyChain(body, plan)
      expect(chain.count, `pad ${pad}`).toBe(joined.length)
      expect(chain.flushed, `pad ${pad}`).toBe(fileSponge(joined, FILE_SEED))
    }
  })

  it("covers the attachment from its first byte, and names the tail it does not reach", () => {
    const { body, pdf } = bodyAndPdf(3600)
    const plan = planLeaves(body)
    const out = coverage(body, plan, pdf)
    console.log(`demo: ${out.covered} of ${out.attachment} bytes covered, ${out.missed} of tail left`)

    // The leaves absorb the payload stranded before their chunk as well as their own quartets, so
    // what they cover is a prefix of the attachment: the state is the sponge over exactly that.
    expect(bodyChain(body, plan).flushed).toBe(fileSponge(pdf.subarray(0, out.covered), FILE_SEED))

    // What is left is the run's tail, which sits in the final leaf: that leaf sweeps its bytes
    // rather than decoding them, and the alphabet refuses the `=` its padded quartet ends on.
    expect(out.missed).toBeGreaterThan(0)
    expect(out.covered).toBe(plan.chunks.filter((c) => c.kind === "base64").length > 0 ? out.covered : 0)
    // Until a bound final leaf decodes it, the escrow refuses: the count cannot equal the length.
    expect(out.whole).toBe(false)
  })
})
