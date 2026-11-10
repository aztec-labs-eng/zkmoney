import { describe, expect, it } from "vitest"
import {
  type BhttpRequest,
  type BhttpResponse,
  DEFAULT_PADDING_BUCKETS,
  decodeRequest,
  decodeResponse,
  encodeRequest,
  encodeResponse,
} from "../src/index.js"
import { hex, toHex } from "./hex.js"

const code = (c: string) => expect.objectContaining({ code: c })

// RFC 9292 Figure 8: a known-length request with its empty content and trailers written out.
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
  authority: "",
  path: "/hello.txt",
  headers: [
    ["user-agent", "curl/7.16.3 libcurl/7.16.3 OpenSSL/0.9.7l zlib/1.2.3"],
    ["host", "www.example.com"],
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
  it("decodes the RFC 9292 examples and encodes them back, truncating empty trailing parts", () => {
    expect(decodeRequest(hex(FIGURE_8))).toEqual(request)
    expect(toHex(encodeRequest(request, []))).toBe(toHex(hex(FIGURE_8)).slice(0, -4))
    expect(decodeResponse(hex(FIGURE_13))).toEqual(response)
    expect(toHex(encodeResponse(response, []))).toBe(toHex(hex(FIGURE_13)))
  })

  // Near 4 KiB the response's framing, status, sections and length prefixes take 20 bytes.
  it.each([
    ["a small message", 1, 1024],
    ["a message that fills a bucket", 4096 - 20, 4096],
    ["a message one byte past a bucket", 4096 - 19, 16384],
    ["a message past the largest bucket", 65536, 131072],
  ])("pads %s to the next bucket and decodes it", (_, size, padded) => {
    const big = { ...response, content: new Uint8Array(size).fill(7) }
    const encoded = encodeResponse(big)
    expect(encoded.length).toBe(padded)
    expect(decodeResponse(encoded)).toEqual(big)
    expect(decodeRequest(encodeRequest(request, DEFAULT_PADDING_BUCKETS))).toEqual(request)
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
    ["non-zero padding", () => decodeResponse(hex("0140c8 000000 0001"))],
    ["a status outside 100..599", () => decodeResponse(hex("01 4258"))],
    ["an uppercase field name", () => decodeResponse(hex("0140c8 04 0141 0178"))],
    ["a pseudo-field", () => decodeResponse(hex("0140c8 0a 07 3a737461747573 01 31"))],
    ["a field value with a newline", () => decodeResponse(hex("0140c8 04 0161 010a"))],
    ["an invalid status to encode", () => encodeResponse({ ...response, status: 103 })],
    ["a non-latin-1 field to encode", () => encodeRequest({ ...request, path: "/€" })],
  ])("refuses %s", (_, run) => {
    expect(run).toThrow(code("bhttp.malformed"))
  })

  it.each([[[0]], [[100, 100]], [[200, 100]], [[1.5]]])("refuses padding buckets %j", (buckets) => {
    expect(() => encodeRequest(request, buckets)).toThrow(code("bhttp.invalidPadding"))
  })
})
