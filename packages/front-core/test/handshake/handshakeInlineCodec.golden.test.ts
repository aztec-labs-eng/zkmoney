import { describe, expect, it } from "vitest"
import { decodeInline, encodeInline } from "../../src/index.js"
import golden from "./fixtures/inline-golden-vector.json"

describe("handshakeInlineCodec golden vector", () => {
  it("decodeInline(fixture.encoded) deep-equals fixture.packet", () => {
    expect(decodeInline(golden.encoded)).toEqual(golden.packet)
  })

  it("encodeInline(fixture.packet) === fixture.encoded (deterministic)", () => {
    expect(encodeInline(golden.packet as Parameters<typeof encodeInline>[0])).toBe(golden.encoded)
  })
})
