import { describe, expect, it } from "vitest"

import { pdfInvoice } from "../../../test/e2e/pdf"
import { payeeOf } from "../total"

const HEADERS = [
  "From: billing@harbourfreight.example",
  'Content-Type: multipart/mixed; boundary="b1"',
].join("\r\n")

function message(text: string[], pdf: Uint8Array): string {
  const b64 = Buffer.from(pdf)
    .toString("base64")
    .replace(/(.{76})/g, "$1\r\n")
  return [
    "--b1",
    "Content-Type: text/plain",
    "",
    ...text,
    "--b1",
    "Content-Type: application/pdf",
    "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="invoice.pdf"',
    "",
    b64,
    "--b1--",
    "",
  ].join("\r\n")
}

describe("the payee of a message", () => {
  it("takes the name and address off the PDF even when the cover names another payee", async () => {
    const pdf = pdfInvoice([
      "Harbour Freight Ltd",
      "Unit 4, Quay Road",
      "Bristol",
      "BS1 4DJ",
      "Invoice INV-2026-0001",
      "Total due GBP 10.00",
    ])
    const found = await payeeOf(
      HEADERS,
      message(["Please find your invoice attached.", "Different Supplier Ltd", "10 Other Road", "London", "SW1A 1AA"], pdf),
    )
    expect(found).toEqual({
      name: "Harbour Freight Ltd",
      at: "letterhead",
      kind: "business",
      source: "pdf",
      address: {
        streetLine1: "Unit 4, Quay Road",
        city: "Bristol",
        postalCode: "BS1 4DJ",
        country: "GBR",
      },
    })
  })

  it("does not borrow the signature's name when the PDF names no payee", async () => {
    const pdf = pdfInvoice(["Invoice INV-2026-0002", "Total due GBP 10.00"])
    const found = await payeeOf(HEADERS, message(["Regards,", "Harbour Freight Ltd"], pdf))
    expect(found).toBeNull()
  })

  it("does not choose a payee between multiple PDFs", async () => {
    const pdf = pdfInvoice(["Harbour Freight Ltd", "Invoice INV-2026-0003", "Total due GBP 10.00"])
    const body = message(["Different Supplier Ltd"], pdf)
    const part = body.slice(body.indexOf("--b1\r\nContent-Type: application/pdf"), body.lastIndexOf("--b1--"))
    expect(await payeeOf(HEADERS, body.replace("--b1--\r\n", `${part}--b1--\r\n`))).toBeNull()
  })

  it("still reads the signed text payee when no PDF is attached", async () => {
    const found = await payeeOf("Content-Type: text/plain", "Harbour Freight Ltd\r\nInvoice INV-2026-0004\r\n")
    expect(found).toMatchObject({ name: "Harbour Freight Ltd", source: "text" })
  })

})
