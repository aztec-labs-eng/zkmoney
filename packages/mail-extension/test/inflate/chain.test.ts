/**
 * The inflate chain over synthetic pages too long for one link, proved in Node.
 *
 * One-page PDFs whose content stream `planLinks` cuts into several links, each proved through the
 * compiled `inflate` bin over the one before: every link's claim is read back and held to the
 * mirror's, the last one closes the stream, and its `link_key` is the bin's own key commitment,
 * which is the value the escrow pins. Behind `PROVE=1`: each link is a real UltraHonk proof of
 * 1.8M gates carrying a recursive verification. The wide page is planned without `PROVE`, which is
 * what holds the bounds to the widest stream the corpus has.
 */

import { describe, expect, it } from "vitest"

import { expectedClaim, LINK_BOUNDS, planLinks, proveChain } from "../../src/prove/inflate/chain"
import { fromPublicInputs } from "../../src/prove/inflate/claim"
import { parseDeflate } from "../../src/prove/inflate/parse"
import { contentStreams } from "../../src/prove/inflate/span"
import type { ProvingPort } from "../../src/prove/tree/port"
import { LEAF_PROOF_SIZE } from "../../src/prove/tree/constants"
import { pdfInvoice } from "../e2e/pdf"

const MINUTES = 60_000

/**
 * The widest content stream the corpus has, in shape: about 12,000 compressed bytes inflating to
 * about 50,000 over some 8,400 tokens, one block. Item lines with pseudo-random codes and figures
 * are the literals; the fixed tail is what a producer's repeated operators and labels compress to.
 */
function widePage(): string[] {
  const words = ["bolt", "washer", "bracket", "hinge", "gasket", "spindle", "flange", "collar"]
  let x = 12345
  const next = () => (x = (x * 1103515245 + 12345) % 2147483648)
  const lines: string[] = []
  for (let i = 0; i < 700; i++) {
    const word = words[next() % words.length]!
    const code = ((next() % 900000) + 100000).toString(36).toUpperCase()
    const qty = (next() % 97) + 1
    const unit = (next() % 99999) / 100 + 1
    lines.push(
      `${i + 1} ${word} ${code} qty ${qty} at ${unit.toFixed(2)} net ${(qty * unit).toFixed(2)}` +
        " each incl. VAT at 20",
    )
  }
  lines.push("Total due 1,234.56 GBP")
  return lines
}

async function wideStream() {
  const { streams, problems } = await contentStreams(pdfInvoice(widePage()))
  expect(problems).toEqual([])
  expect(streams).toHaveLength(1)
  return streams[0]!
}

/** Lines varied enough that the stream is mostly literals and short matches: tokens, not runs. */
function longPage(): string[] {
  const words = ["bolt", "washer", "bracket", "hinge", "gasket", "spindle", "flange", "collar"]
  const lines: string[] = []
  for (let i = 0; i < 240; i++) {
    const word = words[(i * 7) % words.length]!
    const qty = (i * 13) % 17
    const unit = ((i * 37) % 900) / 100 + 1
    lines.push(
      `Line ${i + 1} ${word}-${(i * 31) % 997} qty ${qty} at ${unit.toFixed(2)} net ${(
        qty * unit
      ).toFixed(2)}`,
    )
  }
  lines.push("Total due 1,234.56 GBP")
  return lines
}

describe("the wide page", () => {
  it("fits the link bounds with the corpus' widest stream to spare", async () => {
    const stream = await wideStream()
    const trace = parseDeflate(stream.bytes)
    // zlib's output moves a little between its versions; the shape is what is held.
    expect(stream.span.len).toBeGreaterThanOrEqual(11_959)
    expect(stream.span.len).toBeLessThanOrEqual(LINK_BOUNDS.compressed)
    expect(trace.output.length).toBeGreaterThanOrEqual(49_575)
    expect(trace.output.length).toBeLessThanOrEqual(LINK_BOUNDS.plaintext)
    expect(trace.tokens.length).toBeGreaterThanOrEqual(8_400)
    const links = planLinks(trace)
    expect(links.length).toBe(Math.ceil(trace.tokens.length / (LINK_BOUNDS.tokens - 1)))
    expect(links.at(-1)!.finish).toBe(true)
  })
})

/** Prove a stream's chain and hold every link's claim to the mirror's. */
async function proveAndCheck(
  port: ProvingPort,
  stream: { bytes: Uint8Array; span: { offset: number; len: number } },
) {
  const trace = parseDeflate(stream.bytes)
  const links = planLinks(trace)
  expect(links.length).toBeGreaterThan(1)
  const key = await port.vk("inflate")
  const chain = await proveChain(port, trace, stream.span, {
    onLink(link, index, proof) {
      expect(proof.proofFields, `link ${index} proof length`).toHaveLength(LEAF_PROOF_SIZE)
      expect(fromPublicInputs(proof.publicInputs), `link ${index} claim`).toEqual(
        expectedClaim(trace, stream.span, link, key.hash),
      )
      console.log(
        `link ${index}: tokens ${link.from}..${link.to}, plaintext to ${link.exit.pOff}, ` +
          `bit ${link.exit.bit}, finish ${link.finish}; execute ${proof.executeMs}ms prove ${proof.proveMs}ms`,
      )
    },
  })
  expect(chain.verifies).toBe(true)
  expect(chain.links).toEqual(links)
  expect(chain.claim.closed).toBe(true)
  expect(chain.claim.linkKey).toBe(key.hash)
  expect(chain.claim.exit.pOff).toBe(trace.output.length)
  console.log(
    `${stream.span.len} compressed bytes, ${trace.output.length} inflated, ` +
      `${trace.tokens.length} tokens, ${links.length} links in ${chain.ms}ms`,
  )
  return chain
}

describe.skipIf(!process.env.PROVE)("the inflate chain", () => {
  it(
    "proves a long page's stream as links, each over the last, and closes it",
    async () => {
      const { createNodePort } = await import("../tree/nodePort")
      const { streams, problems } = await contentStreams(pdfInvoice(longPage()))
      expect(problems).toEqual([])
      expect(streams).toHaveLength(1)
      const port = await createNodePort((m) => console.log(m))
      try {
        await proveAndCheck(port, streams[0]!)
      } finally {
        await port.dispose()
      }
    },
    60 * MINUTES,
  )

  it(
    "proves the wide page's stream, which is the corpus' widest in shape",
    async () => {
      const { createNodePort } = await import("../tree/nodePort")
      const stream = await wideStream()
      const port = await createNodePort((m) => console.log(m))
      try {
        const chain = await proveAndCheck(port, stream)
        expect(chain.links.length).toBeGreaterThanOrEqual(7)
      } finally {
        await port.dispose()
      }
    },
    120 * MINUTES,
  )
})
