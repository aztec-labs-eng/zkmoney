import { deflateRawSync, deflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { parseDeflate } from "./parse"
import { inflateInputs, proverToml, TooLargeError, type InflateBounds } from "./witness"

const trace = () => parseDeflate(new Uint8Array(deflateSync(Buffer.from("ab".repeat(400)))))

/** A shape `inflate::verify` could be compiled at; the objects lane's own bounds are its own. */
const BOUNDS: InflateBounds = {
  compressed: 512,
  plaintext: 1024,
  tokens: 256,
  blocks: 2,
  codeLengthTokens: 316,
}

describe("witness packing", () => {
  it("pads every array to the bound the circuit is compiled at", () => {
    const inputs = inflateInputs(trace(), BOUNDS)
    expect(inputs.c).toHaveLength(BOUNDS.compressed)
    expect(inputs.p).toHaveLength(BOUNDS.plaintext)
    expect(inputs.tok_sym).toHaveLength(BOUNDS.tokens)
    expect(inputs.tok_dist_sym).toHaveLength(BOUNDS.tokens)
    expect(inputs.tok_block).toHaveLength(BOUNDS.tokens)
    expect(inputs.blocks).toHaveLength(BOUNDS.blocks)
    for (const block of inputs.blocks) {
      expect(block.cl_sym).toHaveLength(BOUNDS.codeLengthTokens)
    }
  })

  it("pads with symbols the tables have a slot for", () => {
    const inputs = inflateInputs(trace(), BOUNDS)
    for (let i = inputs.n_tokens; i < inputs.tok_sym.length; i++) {
      expect(inputs.tok_sym[i]).toBe(0)
      expect(inputs.tok_dist_sym[i]).toBe(0)
      expect(inputs.tok_block[i]).toBe(0)
    }
  })

  it("keeps a slot past the last token, which the plaintext walk parks on", () => {
    const inputs = inflateInputs(trace(), BOUNDS)
    expect(inputs.n_tokens).toBeLessThan(BOUNDS.tokens)
    expect(() => inflateInputs(trace(), { ...BOUNDS, tokens: inputs.n_tokens })).toThrow(
      /leaves no padding slot/,
    )
  })

  it("refuses a stream that does not fit rather than truncating one", () => {
    const big = parseDeflate(new Uint8Array(deflateRawSync(Buffer.alloc(200000, 0x41))))
    expect(() => inflateInputs(big, { ...BOUNDS, plaintext: 16 })).toThrow(TooLargeError)
  })

  it("writes a Prover.toml with one table per block", () => {
    const toml = proverToml(inflateInputs(trace(), BOUNDS))
    expect(toml.startsWith("[witness]\n")).toBe(true)
    expect(toml.match(/\[\[witness\.blocks\]\]/g)).toHaveLength(BOUNDS.blocks)
    expect(toml).toContain(`n_blocks = "1"`)
    expect(toml).not.toContain("[span]")
    expect(proverToml(inflateInputs(trace(), BOUNDS), { offset: 1005, len: 132 })).toMatch(
      /\[span\]\noffset = "1005"\nlen = "132"\n$/,
    )
  })
})
