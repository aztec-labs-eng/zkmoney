import { describe, expect, it } from "vitest"

import { decodeEncodedWords, decodeTextPart, headerValue, leafParts, parseMessage } from "../mime"
import { buildMail, toBytes, utf8 } from "./fixtures"

const NESTED = [
  "From: Acme <ap@acme.test>",
  "Subject: =?utf-8?Q?Rechnung_f=C3=BCr_M=C3=A4rz?=",
  'Content-Type: multipart/mixed; boundary="outer"',
  "",
  "preamble",
  "--outer",
  'Content-Type: multipart/alternative; boundary="inner"',
  "",
  "--inner",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "Total: =E2=82=AC1.234,56 due=",
  " soon",
  "--inner",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>hi</p>",
  "--inner--",
  "--outer",
  'Content-Type: application/xml; name="ignored.xml"',
  "Content-Transfer-Encoding: base64",
  "Content-Disposition: attachment; filename*0*=utf-8''fact; filename*1*=ur-x.xml",
  "",
  "PGE+PC9hPg==",
  "--outer--",
  "",
].join("\r\n")

describe("parseMessage", () => {
  it("walks nested multiparts down to their leaves", () => {
    const leaves = leafParts(parseMessage(toBytes(NESTED)))
    expect(leaves.map((part) => part.mediaType)).toEqual([
      "text/plain",
      "text/html",
      "application/xml",
    ])
  })

  it("decodes quoted-printable, soft line breaks included", () => {
    const [plain] = leafParts(parseMessage(toBytes(NESTED)))
    expect(decodeTextPart(plain!)).toBe("Total: €1.234,56 due soon")
  })

  it("decodes base64 attachments", () => {
    const leaves = leafParts(parseMessage(toBytes(NESTED)))
    expect(decodeTextPart(leaves[2]!)).toBe("<a></a>")
  })

  it("joins RFC 2231 filename continuations", () => {
    const leaves = leafParts(parseMessage(toBytes(NESTED)))
    expect(leaves[2]!.filename).toBe("factur-x.xml")
  })

  it("keeps headers unfolded and addressable", () => {
    const message = parseMessage(toBytes(NESTED))
    expect(headerValue(message, "FROM")).toBe("Acme <ap@acme.test>")
    expect(headerValue(message, "reply-to")).toBeNull()
  })

  it("survives base64 attachments of arbitrary bytes", () => {
    const payload = Uint8Array.from({ length: 256 }, (_, i) => i)
    const mail = buildMail({
      parts: [{ mediaType: "application/pdf", filename: "a.pdf", body: payload }],
    })
    const [part] = leafParts(parseMessage(mail))
    expect([...part!.body]).toEqual([...payload])
  })

  it("honours the declared charset of a text part", () => {
    const body = Uint8Array.from([0x66, 0x61, 0x63, 0x74, 0x75, 0x72, 0x65, 0x20, 0xe0])
    const mail = buildMail({
      parts: [{ mediaType: "text/plain", charset: "iso-8859-1", body, encoding: "7bit" }],
    })
    const [part] = leafParts(parseMessage(mail))
    expect(decodeTextPart(part!)).toBe("facture à")
  })

  it("treats a message with no MIME structure as one text part", () => {
    const raw = toBytes(["Subject: Hi", "", "just a note"].join("\r\n"))
    const message = parseMessage(raw)
    expect(message.mediaType).toBe("text/plain")
    expect(decodeTextPart(message)).toBe("just a note")
  })
})

describe("decodeEncodedWords", () => {
  it("decodes Q and B words and drops the whitespace between adjacent ones", () => {
    expect(decodeEncodedWords("=?utf-8?Q?Rechnung_f=C3=BCr_M=C3=A4rz?=")).toBe("Rechnung für März")
    expect(decodeEncodedWords("=?utf-8?B?SGVsbG8=?= =?utf-8?B?IHdvcmxk?=")).toBe("Hello world")
    expect(decodeEncodedWords("Invoice =?utf-8?B?4oKs?= now")).toBe("Invoice € now")
  })

  it("leaves plain text alone", () => {
    expect(decodeEncodedWords("Invoice 42")).toBe("Invoice 42")
  })

  it("decodes the subject of a real message", () => {
    const message = parseMessage(toBytes(NESTED))
    expect(decodeEncodedWords(headerValue(message, "subject")!)).toBe("Rechnung für März")
  })

  it("falls back to UTF-8 when the charset label is unknown", () => {
    expect(decodeEncodedWords("=?bogus-charset?B?4oKs?=")).toBe("€")
  })
})

describe("buildMail fixture", () => {
  it("round-trips a utf-8 body through the parser", () => {
    const mail = buildMail({
      parts: [{ mediaType: "text/plain", charset: "utf-8", body: "März €9" }],
    })
    expect(decodeTextPart(parseMessage(mail))).toBe("März €9")
    expect(utf8("€").length).toBe(3)
  })
})
