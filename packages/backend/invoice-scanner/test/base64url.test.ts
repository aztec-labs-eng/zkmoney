import { describe, expect, it } from "vitest"
import { decodeBase64Url } from "../src/gmail/base64url.js"

const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")

describe("decodeBase64Url", () => {
  it("round-trips every byte value, which a string decode cannot", () => {
    const bytes = new Uint8Array(256).map((_, i) => i)
    expect([...decodeBase64Url(encode(bytes))]).toEqual([...bytes])
  })

  it("preserves the bytes a UTF-8 decode would replace", () => {
    // A Latin-1 header and a lone 0x80 continuation byte: both become U+FFFD through a string.
    const bytes = Uint8Array.from([0x46, 0x72, 0x6f, 0x6d, 0x3a, 0x20, 0xe9, 0x80, 0x0d, 0x0a])
    const decoded = decodeBase64Url(encode(bytes))

    expect([...decoded]).toEqual([...bytes])
    expect([...new TextEncoder().encode(new TextDecoder().decode(bytes))]).not.toEqual([...bytes])
  })

  it("keeps CRLF intact, which the body hash is computed over", () => {
    const raw = Buffer.from("Subject: x\r\n\r\nbody\r\n", "latin1")
    expect(Buffer.from(decodeBase64Url(encode(raw)))).toEqual(raw)
  })

  it("accepts the base64url alphabet", () => {
    const bytes = Uint8Array.from([0xfb, 0xef, 0xff])
    const encoded = encode(bytes)

    expect(encoded).toMatch(/[-_]/)
    expect([...decodeBase64Url(encoded)]).toEqual([...bytes])
  })

  it("accepts a value a proxy re-wrapped across lines", () => {
    const bytes = Uint8Array.from([1, 2, 3, 4, 5, 6])
    const wrapped = encode(bytes).replace(/^(.{4})/, "$1\r\n")
    expect([...decodeBase64Url(wrapped)]).toEqual([...bytes])
  })

  it("rejects characters outside the alphabet rather than dropping them", () => {
    expect(() => decodeBase64Url("AAAA*AAA")).toThrow(/not base64url/)
  })

  it("rejects a truncated group, which would shift every byte after it", () => {
    expect(() => decodeBase64Url("AAAAA")).toThrow(/truncated/)
  })

  it("decodes an empty body to no bytes", () => {
    expect(decodeBase64Url("")).toEqual(new Uint8Array())
  })
})
