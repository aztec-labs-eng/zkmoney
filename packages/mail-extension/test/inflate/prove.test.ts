/**
 * The inflate proof over a real invoice's content streams, proved in Node.
 *
 * Both of the Harbour Freight invoice's pages, through the compiled `inflate` bin: each proof is verified,
 * its `InflateClaim` read back, and the two commitments it publishes held to the mirror's over the
 * same bytes, which is the check the escrow's seam will make against the base64 leaf and the page
 * leaves. Behind `PROVE=1`, because each is a real UltraHonk proof of 1.5M gates.
 *
 * The fixture is gitignored and read in place: it carries a supplier's bank details, and nothing
 * from it is asserted on beyond the shape of its two streams. The suite skips without it.
 */

import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { contentCommit, decodedCommit, fromPublicInputs } from "../../src/prove/inflate/claim"
import { parseDeflate } from "../../src/prove/inflate/parse"
import { contentStreams } from "../../src/prove/inflate/span"
import { inflateInputs } from "../../src/prove/inflate/witness"
import { LEAF_PROOF_SIZE } from "../../src/prove/tree/constants"
import { toField } from "../../src/prove/tree/field"

const HARBOUR_FREIGHT = fileURLToPath(
  new URL("../corpus/invoices/supplier-invoice.pdf", import.meta.url),
)

const MINUTES = 60_000

describe.skipIf(!process.env.PROVE || !existsSync(HARBOUR_FREIGHT))("the inflate proof", () => {
  it(
    "proves both of Harbour Freight's content streams and publishes the mirror's commitments",
    async () => {
      const { createNodePort } = await import("../tree/nodePort")
      const { streams, problems } = await contentStreams(
        new Uint8Array(readFileSync(HARBOUR_FREIGHT)),
      )
      expect(problems).toEqual([])
      expect(streams.map((s) => [s.page, s.part, s.span.len])).toEqual([
        [0, 0, 1380],
        [1, 0, 931],
      ])

      const port = await createNodePort((m) => console.log(m))
      try {
        for (const stream of streams) {
          const trace = parseDeflate(stream.bytes)
          expect(trace.startBit).toBe(16)
          expect(trace.endByte + 4).toBe(stream.span.len)

          const proof = await port.prove("inflate", {
            witness: inflateInputs(trace),
            span: stream.span,
          })
          expect(proof.proofFields, "proof length").toHaveLength(LEAF_PROOF_SIZE)
          const verifyStart = Date.now()
          expect(await port.verify("inflate", proof)).toBe(true)
          const verifyMs = Date.now() - verifyStart

          const claim = fromPublicInputs(proof.publicInputs)
          expect(claim).toEqual({
            compressedCommit: toField(decodedCommit(stream.bytes, stream.span.len)),
            compressedOffset: stream.span.offset,
            compressedLen: stream.span.len,
            contentCommit: toField(contentCommit(trace.output)),
            closed: true,
          })
          console.log(
            `page ${stream.page}: ${stream.span.len} compressed bytes at ${stream.span.offset}, ` +
              `${trace.output.length} inflated, ${trace.tokens.length} tokens, ` +
              `${trace.blocks.length} block(s); execute ${proof.executeMs}ms prove ${proof.proveMs}ms ` +
              `verify ${verifyMs}ms; proof ${proof.proofFields.length} fields; ` +
              `compressed_commit ${claim.compressedCommit} content_commit ${claim.contentCommit}`,
          )
        }
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
