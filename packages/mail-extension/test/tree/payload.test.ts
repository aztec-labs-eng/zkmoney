import { describe, expect, it } from "vitest"
import { pdfPayload } from "../../src/prove/tree/payload"
const bytes = (text: string) => new TextEncoder().encode(text)
const headers = 'Content-Type: multipart/mixed; boundary="outer"'
const pdf = "%PDF-1.4\nsynthetic fixture only\n%%EOF"
const encoded = btoa(pdf)
const part = (payload = encoded, encoding = "base64") =>
  `Content-Type: application/pdf\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${payload}`
const message = (content: string) => `--outer\r\n${content}\r\n--outer--\r\n`
describe("signed PDF payload provenance", () => {
  it("retains exact nested MIME offsets including wrapped payload bytes", () => {
    const wrapped = encoded.match(/.{1,7}/g)!.join("\r\n")
    const body = message(
      `Content-Type: multipart/mixed; boundary="inner"\r\n\r\n--inner\r\n${part(
        wrapped,
      )}\r\n--inner--`,
    )
    const found = pdfPayload(headers, bytes(body))!
    expect(body.slice(found.start, found.end)).toBe(wrapped + "\r\n")
    expect(new TextDecoder().decode(found.bytes)).toBe(pdf)
    expect(found.start).toBe(body.indexOf(wrapped))
  })
  it("binds an attachment's location rather than a duplicate string in text", () => {
    const body = message(`Content-Type: text/plain\r\n\r\n${encoded}\r\n--outer\r\n${part()}`)
    expect(pdfPayload(headers, bytes(body))!.start).toBe(body.lastIndexOf(encoded))
  })
  it("refuses a top-level PDF without signed multipart framing", () => {
    expect(() =>
      pdfPayload(
        "Content-Type: application/pdf\r\nContent-Transfer-Encoding: base64",
        bytes(encoded),
      ),
    ).toThrow(/multipart MIME envelope/)
  })
  it("refuses multiple PDF attachments, including identical ones", () => {
    expect(() => pdfPayload(headers, bytes(message(`${part()}\r\n--outer\r\n${part()}`)))).toThrow(
      /multiple/,
    )
  })
  it.each(["Zh==", "Zm9=", "Zg=", "Zg===", "Z g==", "Zg==YQ==", "Zg"])(
    "refuses malformed or noncanonical base64 %s",
    (value) => {
      expect(() => pdfPayload(headers, bytes(message(part(value))))).toThrow(/base64/)
    },
  )
  it("refuses unsupported transfer encoding and empty payload", () => {
    expect(() => pdfPayload(headers, bytes(message(part(pdf, "7bit"))))).toThrow(/not base64/)
    expect(() => pdfPayload(headers, bytes(message(part(""))))).toThrow(/empty/)
  })
  it("leaves a message with no PDF on the ordinary body path", () => {
    expect(pdfPayload("Content-Type: text/plain", bytes("Invoice total GBP 10.00"))).toBeNull()
  })
})
