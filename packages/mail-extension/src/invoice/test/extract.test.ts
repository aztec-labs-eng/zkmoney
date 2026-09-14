import { describe, expect, it } from "vitest"

import { extractInvoice } from "../extract"
import { pdfInvoice } from "../../../test/e2e/pdf"
import { isStructuredInvoice } from "../types"
import { buildMail, buildPdf, ciiXml, toBytes, ublXml } from "./fixtures"

const CHASING_BODY = "Invoice 2026-114 is overdue. Total: 1.190,00 EUR. Zahlbar bis 30.09.2026."

describe("extractInvoice", () => {
  it("reads a standalone CII attachment", async () => {
    const mail = buildMail({
      subject: "Ihre Rechnung",
      parts: [
        { mediaType: "text/plain", body: "Rechnung im Anhang." },
        { mediaType: "application/xml", filename: "factur-x.xml", body: ciiXml() },
      ],
    })
    expect(await extractInvoice(mail)).toEqual({
      method: "cii-xml",
      confidence: "high",
      issuer: "Bäckerei Sonnenschein GmbH",
      reference: "RE-2026-0042",
      totalAmount: "1190.00",
      currency: "EUR",
      issueDate: "2026-09-01",
      dueDate: "2026-09-30",
      origin: { filename: "factur-x.xml", mediaType: "application/xml" },
      warnings: [],
    })
  })

  it("reads a standalone UBL attachment", async () => {
    const mail = buildMail({
      subject: "Invoice INV-77",
      parts: [{ mediaType: "text/xml", filename: "peppol.xml", body: ublXml() }],
    })
    const invoice = await extractInvoice(mail)
    expect(invoice).toMatchObject({ method: "ubl-xml", confidence: "high", currency: "SEK" })
    expect(isStructuredInvoice(invoice!)).toBe(true)
  })

  it("reads Factur-X XML out of a PDF attachment", async () => {
    const pdf = await buildPdf({ attachments: [{ name: "factur-x.xml", content: ciiXml() }] })
    const mail = buildMail({
      subject: "Rechnung",
      parts: [
        { mediaType: "text/plain", body: "Anbei die Rechnung." },
        { mediaType: "application/pdf", filename: "rechnung.pdf", body: pdf },
      ],
    })
    const invoice = await extractInvoice(mail)
    expect(invoice).toMatchObject({
      method: "factur-x",
      confidence: "high",
      reference: "RE-2026-0042",
      origin: {
        filename: "factur-x.xml",
        mediaType: "text/xml",
        containerFilename: "rechnung.pdf",
      },
    })
  })

  it("prefers a structured attachment over anything the body says", async () => {
    const mail = buildMail({
      subject: "Invoice 999 for $5.00",
      parts: [
        { mediaType: "text/plain", body: CHASING_BODY },
        { mediaType: "application/xml", filename: "invoice.xml", body: ublXml() },
      ],
    })
    expect(await extractInvoice(mail)).toMatchObject({ method: "ubl-xml", reference: "INV-77" })
  })

  it("prefers the profile filename when a message carries more than one invoice XML", async () => {
    const mail = buildMail({
      parts: [
        { mediaType: "application/xml", filename: "copy.xml", body: ublXml() },
        { mediaType: "application/xml", filename: "factur-x.xml", body: ciiXml() },
      ],
    })
    expect(await extractInvoice(mail)).toMatchObject({
      method: "cii-xml",
      reference: "RE-2026-0042",
    })
  })

  it("marks an incomplete document medium rather than high", async () => {
    const xml = ciiXml().replace("<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>", "")
    const mail = buildMail({
      parts: [{ mediaType: "application/xml", filename: "f.xml", body: xml }],
    })
    const invoice = await extractInvoice(mail)
    expect(invoice?.confidence).toBe("medium")
    expect(invoice?.warnings).toContain("missing currency")
  })

  it("passes the PDF reader's warnings on to the caller", async () => {
    const pdf = await buildPdf({
      attachments: [{ name: "factur-x.xml", content: ciiXml() }],
      nameTree: false,
    })
    const mail = buildMail({
      parts: [{ mediaType: "application/pdf", filename: "a.pdf", body: pdf }],
    })
    const invoice = await extractInvoice(mail)
    expect(invoice?.warnings).toContain("no EmbeddedFiles name tree; used the catalog /AF array")
  })

  it("falls back to the body when no structured document is attached", async () => {
    const mail = buildMail({
      subject: "Your invoice",
      from: "Widgets Ltd <ap@widgets.test>",
      parts: [{ mediaType: "text/plain", body: CHASING_BODY }],
    })
    const invoice = await extractInvoice(mail)
    expect(isStructuredInvoice(invoice!)).toBe(false)
    expect(invoice).toMatchObject({
      method: "heuristic",
      confidence: "low",
      issuer: "Widgets Ltd",
      reference: "2026-114",
      totalAmount: "1190.00",
      currency: "EUR",
      dueDate: "2026-09-30",
      issueDate: null,
    })
  })

  it("reads an HTML-only body when there is no plain text alternative", async () => {
    const mail = buildMail({
      subject: "Receipt",
      parts: [
        {
          mediaType: "text/html",
          body: "<html><body><p>Invoice A-12</p><p>Total: &euro;20.00</p></body></html>",
        },
      ],
    })
    expect(await extractInvoice(mail)).toMatchObject({ reference: "A-12", totalAmount: "20.00" })
  })

  it("does not fall back to the body when a PDF carries no invoice fields", async () => {
    const pdf = await buildPdf({ attachments: [{ name: "terms.xml", content: "<terms/>" }] })
    const mail = buildMail({
      subject: "Invoice",
      parts: [
        { mediaType: "text/plain", body: CHASING_BODY },
        { mediaType: "application/pdf", filename: "a.pdf", body: pdf },
      ],
    })
    expect(await extractInvoice(mail)).toBeNull()
  })

  it("reads PDF reference and dates without borrowing from its subject or cover", async () => {
    const mail = buildMail({
      subject: "Invoice COVER-999 due 2026-09-30",
      from: "Cover Supplier Ltd <cover@example.test>",
      parts: [
        { mediaType: "text/plain", body: CHASING_BODY },
        { mediaType: "application/pdf", filename: "invoice.pdf", body: pdfInvoice([
          "Invoice PDF-2026-42", "Total due EUR 20.00", "Due date 2026-10-15",
        ]) },
        { mediaType: "application/xml", filename: "invoice.xml", body: ublXml() },
      ],
    })
    expect(await extractInvoice(mail)).toMatchObject({
      method: "heuristic", reference: "PDF-2026-42", totalAmount: "20.00", currency: "EUR",
      dueDate: "2026-10-15", issuer: null,
      origin: { filename: "invoice.pdf", mediaType: "application/pdf" },
    })
  })

  it("refuses multiple PDFs before selecting structured or cover metadata", async () => {
    const pdf = pdfInvoice(["Invoice PDF-2026-42", "Total due EUR 20.00"])
    const mail = buildMail({
      subject: "Invoice COVER-999",
      parts: [
        { mediaType: "text/plain", body: CHASING_BODY },
        { mediaType: "application/pdf", filename: "first.pdf", body: pdf },
        { mediaType: "application/pdf", filename: "second.pdf", body: pdf },
      ],
    })
    expect(await extractInvoice(mail)).toBeNull()
  })

  it("returns nothing for mail that is not an invoice", async () => {
    const mail = buildMail({
      subject: "Lunch",
      parts: [{ mediaType: "text/plain", body: "See you at 1." }],
    })
    expect(await extractInvoice(mail)).toBeNull()
  })

  it("reads a message whose whole body is the invoice XML", async () => {
    const mail = buildMail({ parts: [{ mediaType: "application/xml", body: ciiXml() }] })
    expect(await extractInvoice(mail)).toMatchObject({ method: "cii-xml" })
  })

  it("does not throw on truncated input", async () => {
    expect(await extractInvoice(toBytes("Subject: broken"))).toBeNull()
    expect(await extractInvoice(new Uint8Array(0))).toBeNull()
  })
})
