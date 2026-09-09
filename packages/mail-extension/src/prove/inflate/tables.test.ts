import { describe, expect, it } from "vitest"
import {
  buildCodes,
  CL_ORDER,
  CL_SYMBOLS,
  fixedDistLengths,
  fixedLitLengths,
  reverseBits,
} from "./tables"

describe("canonical codes", () => {
  it("reproduces the RFC 1951 3.2.2 worked example", () => {
    // A, B, C, D with lengths 2, 1, 3, 3 gets codes 10, 0, 110, 111.
    const table = buildCodes([2, 1, 3, 3])
    expect(table?.codes).toEqual([0b10, 0b0, 0b110, 0b111])
  })

  it("gives the fixed literal table the codes RFC 1951 3.2.6 lists", () => {
    const table = buildCodes(fixedLitLengths())
    expect(table?.codes[0]).toBe(0b00110000)
    expect(table?.codes[143]).toBe(0b10111111)
    expect(table?.codes[144]).toBe(0b110010000)
    expect(table?.codes[255]).toBe(0b111111111)
    expect(table?.codes[256]).toBe(0b0000000)
    expect(table?.codes[279]).toBe(0b0010111)
    expect(table?.codes[280]).toBe(0b11000000)
    expect(table?.codes[287]).toBe(0b11000111)
  })

  it("gives every fixed distance symbol a five-bit code equal to its index", () => {
    const table = buildCodes(fixedDistLengths())
    for (let symbol = 0; symbol < 32; symbol++) expect(table?.codes[symbol]).toBe(symbol)
  })

  it("stores the wire form as the code with its own bits reversed", () => {
    const table = buildCodes(fixedLitLengths())!
    for (let symbol = 0; symbol < table.codes.length; symbol++) {
      const length = table.lengths[symbol]!
      expect(table.reversed[symbol]).toBe(reverseBits(table.codes[symbol]!, length))
    }
  })

  it("rejects an over-subscribed code", () => {
    expect(buildCodes([1, 1, 1])).toBeNull()
  })

  it("rejects an incomplete code with more than one symbol", () => {
    expect(buildCodes([1, 2])).toBeNull()
  })

  it("accepts the single one-bit symbol zlib emits for a block with one distance", () => {
    expect(buildCodes([1])).not.toBeNull()
  })

  it("permutes exactly the code-length alphabet", () => {
    expect([...CL_ORDER].sort((a, b) => a - b)).toEqual([...Array(CL_SYMBOLS).keys()])
  })
})
