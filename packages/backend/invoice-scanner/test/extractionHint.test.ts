import { describe, expect, it } from "vitest"

import { createMailCore } from "../src/mailcore/index.js"
import type { ParsedHeaders } from "../src/scan/mailCoreOps.js"

const HEADERS: ParsedHeaders = {
  subject: "Invoice HF-2026-0527",
  fromAddress: "billing@harbourfreight.example",
  date: null,
  attachmentCount: 1,
}

const message = (body: string): Uint8Array =>
  new TextEncoder().encode(
    [
      "From: billing@harbourfreight.example",
      "Subject: Invoice HF-2026-0527",
      "Content-Type: text/plain",
      "",
      body,
    ].join("\r\n"),
  )

const TEXT = [
  "Total due 744.00 GBP",
  "IBAN: GB33 BUKB 2020 1555 5555 55",
  "Account name: Harbour Freight Ltd",
  "",
].join("\r\n")

const hint = {
  amount: { value: "744.00", currency: "GBP" },
  iban: "GB33BUKB20201555555555",
  accountName: "Harbour Freight Limited",
  accountOwnerType: "business" as const,
  address: { streetLine1: "4 Wharf House", city: "Bristol", postalCode: "BS1 4DJ", country: "GBR" },
}

describe("the account filed for an invoice whose text names a total", () => {
  it("takes the holder and the address the page read, and the account both agree on", async () => {
    const found = await createMailCore().extractInvoice(message(TEXT), HEADERS, hint)
    expect(found?.payout).toEqual({
      iban: { value: "GB33BUKB20201555555555", country: "GB", countryAlpha3: "GBR" },
      accountName: "Harbour Freight Limited",
      accountOwnerType: "business",
      address: hint.address,
    })
  })

  it("keeps the text's own holder when the page read none", async () => {
    const { accountName: _dropped, accountOwnerType: _kind, address: _none, ...bare } = hint
    const found = await createMailCore().extractInvoice(message(TEXT), HEADERS, bare)
    expect(found?.payout?.accountName).toBe("Harbour Freight Ltd")
  })

  it("keeps the pair the page read beside the IBAN the text names", async () => {
    const pair = { ...hint, ukAccount: { accountNumber: "55557739", sortCode: "20-00-00" } }
    const found = await createMailCore().extractInvoice(message(TEXT), HEADERS, pair)
    expect(found?.payout?.iban?.value).toBe("GB33BUKB20201555555555")
    expect(found?.payout?.ukAccount).toEqual(pair.ukAccount)
  })

  it("files no account when the page and the text name different ones", async () => {
    const other = { ...hint, iban: "DE89370400440532013000" }
    const found = await createMailCore().extractInvoice(message(TEXT), HEADERS, other)
    expect(found?.amount?.value).toBe("744.00")
    expect(found?.payout).toBeNull()
  })
})
