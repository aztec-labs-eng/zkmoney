import { describe, expect, it } from "vitest"
import { encodeBase64 } from "@obsidion/mail-core"
import { binaryToBytes } from "../bytes"
import { payoutOf, totalOf } from "../total"

/** A one-page PDF whose content stream prints the given line. */
function pdf(line: string): Uint8Array {
  return pdfLines([line])
}

function pdfLines(lines: string[]): Uint8Array {
  const content =
    "BT /F1 12 Tf " + lines.map((l) => `0 -14 Td (${l}) Tj`).join(" ") + " ET"
  return binaryToBytes(
    "%PDF-1.7\n" +
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n" +
      `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n` +
      "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n%%EOF\n",
  )
}

const HEADERS = 'Content-Type: multipart/mixed; boundary="b"'

const bodyWith = (html: string, attachment: Uint8Array | null): string =>
  "--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n" +
  html +
  "\r\n" +
  (attachment
    ? "--b\r\nContent-Type: application/pdf; name=inv.pdf\r\n" +
      "Content-Transfer-Encoding: base64\r\n\r\n" +
      encodeBase64(attachment) +
      "\r\n"
    : "") +
  "--b--\r\n"

describe("finding the payable total", () => {
  it("uses the PDF amount and currency even when the cover names another total", async () => {
    const html = "<p>Total due <b>USD 744.00</b></p>"
    const total = await totalOf(HEADERS, bodyWith(html, pdf("Total due \\2432,231.46")))
    expect(total).toMatchObject({ cents: 223146n, currency: "GBP", source: "pdf" })
    expect(total?.figures).toEqual([{ cents: 223146n, currency: "GBP" }])
  })

  // An entity carries no 0xa3 byte. Handed over raw the body scores nothing at all.
  it("resolves an entity the raw bytes do not contain", async () => {
    const total = await totalOf(HEADERS, bodyWith("<p>Amount due &pound;49.99</p>", null))
    expect(total?.cents).toBe(4999n)
  })

  // The case the PDF path exists for: the figure is only on the document.
  it("reads the attached PDF", async () => {
    const html = "<p>Your invoice is attached.</p>"
    const total = await totalOf(HEADERS, bodyWith(html, pdf("Total due \\2432,231.46")))
    expect(total).toMatchObject({ cents: 223146n, currency: "GBP", source: "pdf" })
  })

  it("finds nothing when neither carries a figure", async () => {
    expect(await totalOf(HEADERS, bodyWith("<p>Thanks.</p>", pdf("No figures here")))).toBeNull()
  })
})

describe("finding where to pay", () => {
  /** Laid out the way a producer does it: one show per line, with the pen moved between them. */
  const REMIT = [
    "Account name: Streets Steele Limited",
    "Account number: 12345678",
    "Sort code: 20-00-00",
  ]

  it("reads a UK remittance block off the attached PDF", async () => {
    const html = "<p>Your invoice is attached.</p>"
    const found = await payoutOf(HEADERS, bodyWith(html, pdfLines(REMIT)))
    expect(found).toMatchObject({
      ukAccount: { accountNumber: "12345678", sortCode: "20-00-00" },
      accountName: "Streets Steele Limited",
      source: "pdf",
    })
  })

  it("ignores a different destination in the covering mail", async () => {
    const html = "<p>Account name: Elevate Ltd<br>IBAN: GB33BUKB20201555555555</p>"
    const found = await payoutOf(HEADERS, bodyWith(html, pdfLines(REMIT)))
    expect(found?.iban).toBeUndefined()
    expect(found?.ukAccount).toEqual({ accountNumber: "12345678", sortCode: "20-00-00" })
    expect(found?.source).toBe("pdf")
  })

  it("finds nothing when neither names one", async () => {
    expect(await payoutOf(HEADERS, bodyWith("<p>Thanks.</p>", pdf("No details")))).toBeNull()
  })
})

describe("a forwarded invoice", () => {
  // Gmail nests multipart/alternative inside multipart/mixed. Splitting the top boundary once
  // reaches only the container, which is not a text part, so the figures vanish.
  const nested =
    "--b\r\nContent-Type: multipart/alternative; boundary=\"c\"\r\n\r\n" +
    "--c\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" +
    "Total due 744.00\r\n" +
    "--c\r\nContent-Type: text/html; charset=utf-8\r\n\r\n" +
    "<p>Total due <b>&pound;744.00</b></p>\r\n" +
    "--c--\r\n" +
    "--b--\r\n"

  it("reaches the total inside the nested alternative", async () => {
    expect(await totalOf(HEADERS, nested)).toMatchObject({ cents: 74400n, currency: "GBP" })
  })

  it("reaches a remittance block inside it too", async () => {
    const body = nested.replace(
      "Total due 744.00",
      "Account name: Streets Steele Limited\r\nAccount number: 12345678\r\nSort code: 20-00-00",
    )
    expect((await payoutOf(HEADERS, body))?.ukAccount).toEqual({
      accountNumber: "12345678",
      sortCode: "20-00-00",
    })
  })

  // Quoted-printable is how Gmail sends composed mail, and the pound sign arrives as =C2=A3.
  it("reads a quoted-printable body", async () => {
    const qp =
      "--b\r\nContent-Type: text/html; charset=utf-8\r\n" +
      "Content-Transfer-Encoding: quoted-printable\r\n\r\n" +
      "<p>Total due =C2=A32,231.46</p>\r\n--b--\r\n"
    expect(await totalOf(HEADERS, qp)).toMatchObject({ cents: 223146n, currency: "GBP" })
  })
})


describe("one invoice artifact", () => {
  it("does not borrow a missing total or destination from the cover", async () => {
    const body = bodyWith(
      "<p>Total due GBP 744.00<br>IBAN GB33BUKB20201555555555</p>",
      pdf("Invoice INV-2026-01"),
    )
    expect(await totalOf(HEADERS, body)).toBeNull()
    expect(await payoutOf(HEADERS, body)).toBeNull()
  })

  it("refuses all fields when two PDFs compete, including identical attachments", async () => {
    const body = bodyWith("<p>Total due GBP 744.00</p>", pdfLines([
      "Total due GBP 10.00", "IBAN GB33BUKB20201555555555",
    ]))
    const start = body.indexOf("--b\r\nContent-Type: application/pdf")
    const part = body.slice(start, body.lastIndexOf("--b--"))
    const multiple = body.replace("--b--\r\n", `${part}--b--\r\n`)
    expect(await totalOf(HEADERS, multiple)).toBeNull()
    expect(await payoutOf(HEADERS, multiple)).toBeNull()
  })
})
