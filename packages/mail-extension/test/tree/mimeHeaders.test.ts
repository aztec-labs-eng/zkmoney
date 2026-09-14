import { describe, expect, it } from "vitest"
import { emptyMimeHeader, mimeHeaderByte, parseRootMimeHeaders } from "../../src/prove/tree/mime"

const readBoundary = (headers: string) => {
  const parsed = parseRootMimeHeaders(headers)
  return String.fromCharCode(...parsed.boundary.slice(0, parsed.boundary_len))
}

describe("shared MIME structural header grammar", () => {
  it.each([
    'Content-Type: multipart/mixed; boundary="outer"',
    "content-type: MULTIPART/MIXED; BOUNDARY=outer",
    'X-Test: ignored\r\nContent-Type:\r\n\tmultipart/alternative;\r\n boundary = "outer"',
    'Content-Transfer-Encoding: 8bit\r\nContent-Type: multipart/mixed; charset=utf-8; boundary="outer"',
    'Content-Disposition: inline; filename="arbitrary\\\"name"\r\nContent-Type: multipart/mixed; boundary="outer"',
    'Content-Type: multipart/mixed; boundary="outer"\r\nX-Test: one\r\n two',
  ])("reads unambiguous root framing through normal header variation", (headers) => {
    expect(readBoundary(headers)).toBe("outer")
  })

  it("preserves case and allowed interior spaces in quoted boundary values", () => {
    expect(readBoundary('Content-Type: multipart/mixed; boundary="Outer Case"')).toBe("Outer Case")
  })

  it.each([
    ['Content-Type: multipart/mixed; boundary="outer"\r\ncontent-type: multipart/mixed; boundary="outer"', /duplicate/],
    ['Content-Type: multipart/mixed; boundary="outer"\r\nContent-Transfer-Encoding: 7bit\r\nCONTENT-TRANSFER-ENCODING: 7bit', /duplicate/],
    ['Content-Type: multipart/mixed; boundary="outer"; BOUNDARY="outer"', /duplicate/],
    ['Content-Type: multipart/mixed; boundary="outer"; boundary*=utf-8\'\'other', /extended boundary/],
    ['Content-Type: multipart/mixed; boundary*0="outer"; boundary*1="other"', /extended boundary/],
    ['Content-Type: multipart/mixed; boundary=""', /empty/],
    ['Content-Type: multipart/mixed; boundary="outer "', /whitespace/],
    ['Content-Type: multipart/mixed; boundary="unterminated', /incomplete/],
    ['Content-Type: multipart/mixed; boundary="outer"; bad', /incomplete/],
    ['Content-Type: multipart/mixed', /boundary/],
    ['Content-Type: multipart/signed; boundary="outer"', /multipart/],
    ['Content-Type: message/rfc822', /message/],
    ['Content-Type: multipart/mixed; boundary="outer"\r\nContent-Transfer-Encoding: base64', /encoding/],
    ['Content-Type: multipart/mixed; boundary="outer"\r\nContent-Transfer-Encoding: quoted-printable', /encoding/],
    ['Content-Type: multipart/mixed; boundary="outer"\nX-Test: bare LF', /header/],
    ['Content-Type: multipart/mixed; boundary="outer"\rX-Test: bare CR', /CR/],
    [' Content-Type: multipart/mixed; boundary="outer"', /header/],
    ['Content-Type: multipart/mixed; boundary="outer"\r\n\r\nInjected body', /separator/],
  ] as const)("refuses malformed or ambiguous root headers", (headers, error) => {
    expect(() => parseRootMimeHeaders(headers)).toThrow(error)
  })

  it("applies independent token, physical line and header-count bounds", () => {
    const root = 'Content-Type: multipart/mixed; boundary="outer"'
    expect(() => parseRootMimeHeaders(`Content-Type: ${"a".repeat(32)}/plain`)).toThrow(/31/)
    expect(() => parseRootMimeHeaders(`${root}\r\nX-Test: ${"a".repeat(999)}`)).toThrow(/998/)
    expect(() => parseRootMimeHeaders(`${root}\r\n${Array(64).fill("X-Test: value").join("\r\n")}`)).toThrow(/64/)
  })

  it("carries names, quoted escapes and folded parameters across every possible split", () => {
    const input = new TextEncoder().encode(
      'cOnTeNt-TyPe: multipart/mixed;\r\n\tboundary="Outer"; name="escaped\\\"value"\r\nContent-Transfer-Encoding: 7bit\r\n\r\n',
    )
    const all = emptyMimeHeader()
    for (const byte of input) mimeHeaderByte(all, byte)
    for (let split = 0; split <= input.length; split++) {
      let state = emptyMimeHeader()
      for (const byte of input.subarray(0, split)) mimeHeaderByte(state, byte)
      state = structuredClone(state)
      for (const byte of input.subarray(split)) mimeHeaderByte(state, byte)
      expect(state).toEqual(all)
    }
  })
})
