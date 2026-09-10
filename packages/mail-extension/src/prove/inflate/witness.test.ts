import { deflateRawSync, deflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { parseDeflate } from "./parse"
import { CIRCUIT_BOUNDS, inflateInputs, proverToml, TooLargeError } from "./witness"

const trace = () => parseDeflate(new Uint8Array(deflateSync(Buffer.from("ab".repeat(400)))))

describe("witness packing", () => {
  it("pads every array to the bound the circuit is compiled at", () => {
    const inputs = inflateInputs(trace())
    expect(inputs.c).toHaveLength(CIRCUIT_BOUNDS.compressed)
    expect(inputs.p).toHaveLength(CIRCUIT_BOUNDS.plaintext)
    expect(inputs.tok_sym).toHaveLength(CIRCUIT_BOUNDS.tokens)
    expect(inputs.tok_dist_sym).toHaveLength(CIRCUIT_BOUNDS.tokens)
    expect(inputs.tok_block).toHaveLength(CIRCUIT_BOUNDS.tokens)
    expect(inputs.blocks).toHaveLength(CIRCUIT_BOUNDS.blocks)
    for (const block of inputs.blocks) {
      expect(block.cl_sym).toHaveLength(CIRCUIT_BOUNDS.codeLengthTokens)
    }
  })

  it("pads with symbols the tables have a slot for", () => {
    const inputs = inflateInputs(trace())
    for (let i = inputs.n_tokens; i < inputs.tok_sym.length; i++) {
      expect(inputs.tok_sym[i]).toBe(0)
      expect(inputs.tok_dist_sym[i]).toBe(0)
      expect(inputs.tok_block[i]).toBe(0)
    }
  })

  it("keeps a slot past the last token, which the plaintext walk parks on", () => {
    const inputs = inflateInputs(trace())
    expect(inputs.n_tokens).toBeLessThan(CIRCUIT_BOUNDS.tokens)
  })

  it("refuses a stream that does not fit rather than truncating one", () => {
    const big = parseDeflate(new Uint8Array(deflateRawSync(Buffer.alloc(200000, 0x41))))
    expect(() => inflateInputs(big, { ...CIRCUIT_BOUNDS, plaintext: 16 })).toThrow(TooLargeError)
  })

  it("writes a Prover.toml with one table per block", () => {
    const toml = proverToml(inflateInputs(trace()))
    expect(toml.startsWith("[witness]\n")).toBe(true)
    expect(toml.match(/\[\[witness\.blocks\]\]/g)).toHaveLength(CIRCUIT_BOUNDS.blocks)
    expect(toml).toContain(`n_blocks = "1"`)
    expect(toml).not.toContain("[span]")
    expect(proverToml(inflateInputs(trace()), { offset: 1005, len: 132 })).toMatch(
      /\[span\]\noffset = "1005"\nlen = "132"\n$/,
    )
  })
})
