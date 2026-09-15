/**
 * The inflate chain over a real invoice's content streams, proved in Node.
 *
 * Both of the Harbour Freight invoice's pages, through the compiled `inflate` bin: each stream is
 * one link, its `InflateClaim` read back, and the two commitments it publishes held to the mirror's
 * over the same bytes, which is the check the escrow's seam makes against the objects root and the
 * page leaves. Behind `PROVE=1`, because each is a real UltraHonk proof of 1.7M gates.
 *
 * The fixture is gitignored and read in place: it carries a supplier's bank details, and nothing
 * from it is asserted on beyond the shape of its two streams. The suite skips without it.
 */

import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { expectedClaim, proveChain } from "../../src/prove/inflate/chain"
import { parseDeflate } from "../../src/prove/inflate/parse"
import { contentStreams } from "../../src/prove/inflate/span"
import { LEAF_PROOF_SIZE } from "../../src/prove/tree/constants"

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
        const key = await port.vk("inflate")
        for (const stream of streams) {
          const trace = parseDeflate(stream.bytes)
          expect(trace.startBit).toBe(16)
          expect(trace.endByte + 4).toBe(stream.span.len)

          const chain = await proveChain(port, trace, stream.span)
          expect(chain.links).toHaveLength(1)
          expect(chain.lane.proofFields, "proof length").toHaveLength(LEAF_PROOF_SIZE)
          expect(chain.verifies).toBe(true)
          expect(chain.claim).toEqual(expectedClaim(trace, stream.span, chain.links[0]!, key.hash))
          expect(chain.claim.closed).toBe(true)
          console.log(
            `page ${stream.page}: ${stream.span.len} compressed bytes at ${stream.span.offset}, ` +
              `${trace.output.length} inflated, ${trace.tokens.length} tokens, ` +
              `${trace.blocks.length} block(s); ${chain.ms}ms; ` +
              `compressed_commit ${chain.claim.compressedCommit} content_commit ${chain.claim.contentCommit}`,
          )
        }
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
