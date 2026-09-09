/** The body's trip across the worker/document boundary. */

import { describe, expect, it } from "vitest"
import { decodeBody, encodeBody } from "../../src/prove/offscreen/protocol"

describe("encodeBody", () => {
  it("round-trips bytes a message actually contains", () => {
    for (const length of [0, 1, 255, 4096, 87_040]) {
      // Every byte value, including the ones a naive string round trip mangles.
      const body = Uint8Array.from({ length }, (_, i) => (i * 7) % 256)
      expect(Array.from(decodeBody(encodeBody(body)))).toEqual(Array.from(body))
    }
  })

  it("survives a body past the spread-argument limit", () => {
    // `String.fromCharCode(...bytes)` throws over ~65k arguments; the chunking is why it does not.
    const body = new Uint8Array(200_000).fill(0xff)
    expect(decodeBody(encodeBody(body)).length).toBe(body.length)
  })
})
