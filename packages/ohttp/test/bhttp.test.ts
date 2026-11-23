import { describe, expect, it } from "vitest"
import {
  type BhttpRequest,
  type BhttpResponse,
  DEFAULT_PADDING_BUCKETS,
  type Field,
  decodeRequest,
  decodeResponse,
  encodeRequest,
  encodeResponse,
} from "../src/index.js"
import { hex, toHex } from "./hex.js"

const code = (c: string) => expect.objectContaining({ code: c })

// RFC 9292 Figure 8: a known-length request that names its host in a `host` field.
const FIGURE_8 = `
  00034745 54056874 74707300 0a2f6865 6c6c6f2e 74787440 6c0a7573 65722d61
  67656e74 34637572 6c2f372e 31362e33 206c6962 6375726c 2f372e31 362e3320
  4f70656e 53534c2f 302e392e 376c207a 6c69622f 312e322e 3304686f 73740f77
  77772e65 78616d70 6c652e63 6f6d0f61 63636570 742d6c61 6e677561 67650665
  6e2c206d 690000`
// RFC 9292 Figure 13: a known-length response with content and a trailer.
const FIGURE_13 =
  "0140c800 1d546869 7320636f 6e74656e 7420636f 6e746169 6e732043 524c462e 0d0a0d07 74726169 6c657204 74657874"

const request: BhttpRequest = {
  method: "GET",
  scheme: "https",
  authority: "www.example.com",
  path: "/hello.txt",
  headers: [
    ["user-agent", "curl/7.16.3 libcurl/7.16.3 OpenSSL/0.9.7l zlib/1.2.3"],
    ["accept-language", "en, mi"],
  ],
  content: new Uint8Array(0),
  trailers: [],
}
const response: BhttpResponse = {
  status: 200,
  headers: [],
  content: new TextEncoder().encode("This content contains CRLF.\r\n"),
  trailers: [["trailer", "text"]],
}

describe("binary HTTP", () => {
  it("decodes the RFC 9292 response example and encodes it back", () => {
    expect(decodeResponse(hex(FIGURE_13))).toEqual(response)
    expect(toHex(encodeResponse(response, []))).toBe(toHex(hex(FIGURE_13)))
  })

  it.each([
    [
      "only empty trailers",
      { ...response, trailers: [] },
      `0140c8 00 1d ${toHex(response.content)}`,
    ],
    [
      "empty content and trailers",
      { ...response, content: new Uint8Array(0), trailers: [] },
      "0140c8 00",
    ],
    [
      "nothing before the trailers",
      { ...response, content: new Uint8Array(0) },
      "0140c8 00 00 0d 07747261696c6572 0474657874",
    ],
  ])("truncates %s but never the header section", (_, message, expected) => {
    expect(toHex(encodeResponse(message, []))).toBe(toHex(hex(expected)))
  })

  // Near 4 KiB the response's framing, status, sections and length prefixes take 20 bytes.
  it.each([
    ["a small message", 1, 1024],
    ["a message that fills a bucket", 4096 - 20, 4096],
    ["a message one byte past a bucket", 4096 - 19, 16384],
    ["a message past 64 KiB", 65536, 262144],
    ["a message past the largest bucket", 4194304, 8388608],
  ])("pads %s to the next bucket and decodes it", (_, size, padded) => {
    const big = { ...response, content: new Uint8Array(size).fill(7) }
    const encoded = encodeResponse(big)
    expect(encoded.length).toBe(padded)
    const { content, ...rest } = decodeResponse(encoded)
    expect(rest).toEqual({ status: big.status, headers: big.headers, trailers: big.trailers })
    expect(Buffer.compare(content, big.content)).toBe(0)
  })

  it("pads to the buckets it is given", () => {
    expect(encodeRequest(request, [300, 600]).length).toBe(300)
    expect(encodeRequest(request, [50]).length).toBe(
      Math.ceil(encodeRequest(request, []).length / 50) * 50,
    )
  })

  it("skips informational responses", () => {
    expect(decodeResponse(hex("01 4066 00 40c8 00 00 00"))).toEqual({
      ...response,
      content: new Uint8Array(0),
      trailers: [],
    })
  })

  it.each([
    ["an indeterminate-length request", () => decodeRequest(hex("02034745540568747470730000"))],
    ["a response as a request", () => decodeRequest(hex("0140c8"))],
    ["a request as a response", () => decodeResponse(hex("00034745540568747470730000"))],
    ["truncated control data", () => decodeRequest(hex("0003474554056874"))],
    ["a truncated header section", () => decodeRequest(hex(FIGURE_8).subarray(0, 40))],
    ["RFC 9292 Figure 8, which has a host field", () => decodeRequest(hex(FIGURE_8))],
    ["non-zero padding", () => decodeResponse(hex("0140c8 000000 0001"))],
    ["a status outside 100..599", () => decodeResponse(hex("01 4258"))],
    ["an uppercase field name", () => decodeResponse(hex("0140c8 04 0141 0178"))],
    ["a pseudo-field", () => decodeResponse(hex("0140c8 0a 07 3a737461747573 01 31"))],
    ["a field value with a newline", () => decodeResponse(hex("0140c8 04 0161 010a"))],
    [
      "non-zero padding in a request",
      () => decodeRequest(hex("00 034745 54 056874747073 00 012f 00 00 00 0001")),
    ],
    ["a field value with a leading space", () => decodeResponse(hex("0140c8 05 0161 022078"))],
    ["a field value with a trailing tab", () => decodeResponse(hex("0140c8 05 0161 027809"))],
    ["a field value with a NUL", () => decodeResponse(hex("0140c8 06 0161 03780078"))],
    ["a field value with a CTL", () => decodeResponse(hex("0140c8 06 0161 03780178"))],
    ["a field value with DEL", () => decodeResponse(hex("0140c8 06 0161 03787f78"))],
    [
      "a pseudo-field in trailers",
      () => decodeResponse(hex("0140c8 00 00 0a 07 3a737461747573 01 31")),
    ],
    ["a 1xx response truncated before its header section", () => decodeResponse(hex("01 4066"))],
    ["a length prefix past the end", () => decodeResponse(hex("0140c8 80ffffff 00"))],
    [
      "a length prefix past the safe integer range",
      () => decodeResponse(hex("0140c8 ffffffffffffffff")),
    ],
    ["an invalid status to encode", () => encodeResponse({ ...response, status: 103 })],
    ["a non-latin-1 field to encode", () => encodeRequest({ ...request, path: "/€" })],
  ])("refuses %s", (_, run) => {
    expect(run).toThrow(code("bhttp.malformed"))
  })

  const controlRefusals: [string, Partial<BhttpRequest>][] = [
    ["an empty method", { method: "" }],
    ["a method with a space and CRLF", { method: "G T\r\n" }],
    ["an empty scheme", { scheme: "" }],
    ["a scheme other than http or https", { scheme: "ftp" }],
    ["an authority with userinfo", { authority: "evil@a.com" }],
    ["an authority with a space", { authority: "a .com" }],
    ["an authority with a CTL", { authority: "a.com\r\n" }],
    ["an authority with a path", { authority: "a.com/x" }],
    ["an empty authority", { authority: "" }],
    ["an authority with an empty host", { authority: ":443" }],
    ["an authority with a stray bracket", { authority: "a]b.com" }],
    ["an empty path", { path: "" }],
    ["a path without a leading slash", { path: "x" }],
    ["a path with CRLF", { path: "/x\r\nHost: y" }],
    ["a path with a space", { path: "/a b" }],
    ["a path with a fragment", { path: "/a#b" }],
    ["a network-path reference", { path: "//evil.example/x" }],
    ["a path with a backslash", { path: "/\\evil.example/x" }],
    ["an asterisk path for a method other than OPTIONS", { path: "*" }],
    ["a 100-continue expectation", { headers: [["expect", "100-Continue"]] }],
    ["a 100-continue expectation in a list", { headers: [["expect", "x, 100-continue"]] }],
    ["a host field", { headers: [["host", "www.example.com"]] }],
    ["a host field in trailers", { trailers: [["host", "evil.example"]] }],
    ...["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade"].map(
      (name): [string, Partial<BhttpRequest>] => [`a ${name} field`, { headers: [[name, "x"]] }],
    ),
    ["a te field other than trailers", { headers: [["te", "gzip"]] }],
    ["a content-length that is not the content's", { headers: [["content-length", "1"]] }],
    ["a content-length that is not a number", { headers: [["content-length", "0x0"]] }],
  ]

  it.each(controlRefusals)("refuses to encode or decode %s", (_, change) => {
    const bad = { ...request, headers: [], ...change }
    expect(() => encodeRequest(bad, [])).toThrow(code("bhttp.malformed"))
    expect(() => decodeRequest(encodeUnchecked(bad))).toThrow(code("bhttp.malformed"))
  })

  it.each([
    ["an asterisk path", { method: "OPTIONS", path: "*" }],
    ["http with an authority and port", { scheme: "http", authority: "[::1]:8080" }],
    ["a path with a query", { path: "/a?b=c&d=%20" }],
    ["a field value with an inner tab and obs-text", { headers: [["x", "a\tb\xe9"]] as const }],
    ["te: trailers", { headers: [["te", "trailers"]] as const }],
    [
      "a content-length that matches",
      { headers: [["content-length", "2"]] as const, content: Uint8Array.of(1, 2) },
    ],
    [
      "an expectation that only contains 100-continue",
      { headers: [["expect", "x100-continuex"]] as const },
    ],
  ])("accepts %s", (_, change) => {
    const ok = { ...request, ...change }
    expect(decodeRequest(encodeRequest(ok, []))).toEqual(ok)
  })

  it("decodes up to 256 fields in a section, and refuses more either way", () => {
    // Each field is `x:`, 3 bytes, so the section length is a 2-byte varint.
    const withFields = (n: number) =>
      hex(
        `00 03474554 056874747073 0161 012f ${(0x4000 | (3 * n)).toString(16)}` +
          `${"017800".repeat(n)} 00 00`,
      )
    expect(decodeRequest(withFields(256)).headers).toHaveLength(256)
    expect(() => decodeRequest(withFields(257))).toThrow(code("bhttp.malformed"))
    const headers = Array.from({ length: 257 }, (): Field => ["x", ""])
    expect(() => encodeRequest({ ...request, headers }, [])).toThrow(code("bhttp.malformed"))
  })

  it("freezes the default padding buckets", () => {
    expect(Object.isFrozen(DEFAULT_PADDING_BUCKETS)).toBe(true)
  })

  it.each([[[0]], [[100, 100]], [[200, 100]], [[1.5]]])("refuses padding buckets %j", (buckets) => {
    expect(() => encodeRequest(request, buckets)).toThrow(code("bhttp.invalidPadding"))
  })
})

/** RFC 9292 §3.4 known-length request framing with no control-data or field checks. */
function encodeUnchecked(r: BhttpRequest): Uint8Array {
  const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0))
  const prefixed = (b: Uint8Array) => {
    if (b.length > 63) throw new Error("test helper takes only short parts")
    return Uint8Array.of(b.length, ...b)
  }
  const fields = (list: BhttpRequest["headers"]) =>
    prefixed(
      Uint8Array.from(list.flatMap(([n, v]) => [...prefixed(latin1(n)), ...prefixed(latin1(v))])),
    )
  return Uint8Array.of(
    0,
    ...[r.method, r.scheme, r.authority, r.path].flatMap((p) => [...prefixed(latin1(p))]),
    ...fields(r.headers),
    ...prefixed(r.content),
    ...fields(r.trailers),
  )
}
