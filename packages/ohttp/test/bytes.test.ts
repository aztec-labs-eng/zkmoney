import { describe, expect, it } from "vitest"
import { Reader, varint } from "../src/bytes.js"
import { hex, toHex } from "./hex.js"

const code = (c: string) => expect.objectContaining({ code: c })

// RFC 9000 Appendix A.1 examples, plus the boundaries of each length.
describe("varint", () => {
  it.each([
    [37, "25"],
    [15293, "7bbd"],
    [494878333, "9d7f3e7d"],
    [0x3fffffff, "bfffffff"],
    [0x40000000, "c000000040000000"],
    [Number.MAX_SAFE_INTEGER, "c01fffffffffffff"],
  ])("encodes and decodes %d", (value, encoded) => {
    expect(toHex(varint(value))).toBe(encoded)
    expect(new Reader(hex(encoded), "bhttp.malformed").varint()).toBe(value)
  })

  it("decodes a non-minimal encoding", () => {
    expect(new Reader(hex("4025"), "bhttp.malformed").varint()).toBe(37)
  })

  it("refuses values it cannot carry", () => {
    expect(() => new Reader(hex("c2197c5eff14e88c"), "bhttp.malformed").varint()).toThrow(
      code("bhttp.malformed"),
    )
    for (const bad of [-1, 1.5, 2 ** 62]) expect(() => varint(bad)).toThrow(code("bhttp.malformed"))
  })
})
