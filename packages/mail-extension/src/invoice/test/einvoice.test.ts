import { describe, expect, it } from "vitest"

import { detectEInvoiceFormat, readEInvoice } from "../einvoice"
import { parseXml } from "../xml"
import { ciiXml, ublXml } from "./fixtures"

const read = (xml: string) => readEInvoice(parseXml(xml))

describe("CII", () => {
  it("reads every field a payment needs", () => {
    expect(read(ciiXml())).toEqual({
      format: "cii",
      issuer: "Bäckerei Sonnenschein GmbH",
      reference: "RE-2026-0042",
      totalAmount: "1190.00",
      currency: "EUR",
      issueDate: "2026-09-01",
      dueDate: "2026-09-30",
      warnings: [],
    })
  })

  it("prefers the amount still payable over the gross total", () => {
    const xml = ciiXml().replace(
      "<ram:DuePayableAmount>1190.00</ram:DuePayableAmount>",
      "<ram:DuePayableAmount>190.00</ram:DuePayableAmount>",
    )
    expect(read(xml)?.totalAmount).toBe("190.00")
  })

  it("falls back to the gross total when nothing is stated as payable", () => {
    const xml = ciiXml().replace(/<ram:DuePayableAmount>.*<\/ram:DuePayableAmount>/, "")
    expect(read(xml)?.totalAmount).toBe("1190.00")
  })

  it("reads the ZUGFeRD 1.0 element names", () => {
    const legacy = `<rsm:CrossIndustryDocument
        xmlns:rsm="urn:ferd:CrossIndustryDocument:invoice:1p0"
        xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:12"
        xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:15">
        <rsm:HeaderExchangedDocument>
          <ram:ID>ZF1-9</ram:ID>
          <ram:IssueDateTime><udt:DateTimeString format="102">20260102</udt:DateTimeString></ram:IssueDateTime>
        </rsm:HeaderExchangedDocument>
        <rsm:SpecifiedSupplyChainTradeTransaction>
          <ram:ApplicableSupplyChainTradeAgreement>
            <ram:SellerTradeParty><ram:Name>Alt Producer</ram:Name></ram:SellerTradeParty>
          </ram:ApplicableSupplyChainTradeAgreement>
          <ram:ApplicableSupplyChainTradeSettlement>
            <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
            <ram:SpecifiedTradeSettlementMonetarySummation>
              <ram:GrandTotalAmount>42.00</ram:GrandTotalAmount>
            </ram:SpecifiedTradeSettlementMonetarySummation>
          </ram:ApplicableSupplyChainTradeSettlement>
        </rsm:SpecifiedSupplyChainTradeTransaction>
      </rsm:CrossIndustryDocument>`
    const fields = read(legacy)
    expect(fields).toMatchObject({
      reference: "ZF1-9",
      issuer: "Alt Producer",
      totalAmount: "42.00",
    })
    expect(fields?.warnings).toContain("missing due date")
  })

  it("takes the currency off the amount when the header omits it", () => {
    const xml = ciiXml()
      .replace("<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>", "")
      .replace("<ram:DuePayableAmount>", '<ram:DuePayableAmount currencyID="CHF">')
    expect(read(xml)?.currency).toBe("CHF")
  })

  it("warns rather than inventing a number when the amount is not numeric", () => {
    const xml = ciiXml({ total: "on request" })
    const fields = read(xml)
    expect(fields?.totalAmount).toBeNull()
    expect(fields?.warnings).toContain("amount not numeric: on request")
  })

  it("accepts an off-spec comma decimal separator", () => {
    expect(read(ciiXml({ total: "1190,00" }))?.totalAmount).toBe("1190.00")
  })
})

describe("UBL", () => {
  it("reads every field a payment needs", () => {
    expect(read(ublXml())).toEqual({
      format: "ubl",
      issuer: "Nordic Widgets AB",
      reference: "INV-77",
      totalAmount: "2500.50",
      currency: "SEK",
      issueDate: "2026-08-14",
      dueDate: "2026-09-13",
      warnings: [],
    })
  })

  it("falls back to the legal entity name and the amount's currencyID", () => {
    const xml = ublXml()
      .replace(/<cac:PartyName>[\s\S]*?<\/cac:PartyName>/, "")
      .replace("<cbc:DocumentCurrencyCode>SEK</cbc:DocumentCurrencyCode>", "")
    expect(read(xml)).toMatchObject({ issuer: "Nordic Widgets AB AB", currency: "SEK" })
  })

  it("finds a due date carried on the payment means", () => {
    const xml = ublXml()
      .replace("<cbc:DueDate>2026-09-13</cbc:DueDate>", "")
      .replace(
        "<cac:LegalMonetaryTotal>",
        "<cac:PaymentMeans><cbc:PaymentDueDate>2026-10-01</cbc:PaymentDueDate></cac:PaymentMeans><cac:LegalMonetaryTotal>",
      )
    expect(read(xml)?.dueDate).toBe("2026-10-01")
  })
})

describe("detection", () => {
  it("names the syntax it recognises", () => {
    expect(detectEInvoiceFormat(parseXml(ciiXml()))).toBe("cii")
    expect(detectEInvoiceFormat(parseXml(ublXml()))).toBe("ubl")
  })

  it("refuses an <Invoice> that does not identify itself as UBL", () => {
    expect(detectEInvoiceFormat(parseXml("<Invoice><ID>1</ID></Invoice>"))).toBeNull()
    expect(read("<Invoice><ID>1</ID></Invoice>")).toBeNull()
  })

  it("refuses unrelated XML", () => {
    expect(read("<html><body>hi</body></html>")).toBeNull()
    expect(readEInvoice(null)).toBeNull()
  })
})
