import { describe, expect, it } from "vitest"

import { findPayee } from "../payee"

describe("the payee a document names", () => {
  it("is the company over the bank block", () => {
    const text = [
      "Invoice RE0512",
      "For our services we kindly request the following payment.",
      "Some Client Limited",
      "10 Example Street",
      "Nordwind GmbH",
      "Landesbank Berlin - Berliner Sparkasse",
      "IBAN: DE89 3704 0044 0532 0130 00",
      "BIC: COBADEFFXXX",
    ].join("\n")
    expect(findPayee(text)).toEqual({ name: "Nordwind GmbH", at: "bank" })
  })

  it("takes the account line's own name when the block is labelled", () => {
    const text = [
      "Harbour Freight Ltd",
      "Unit 4, Quay Road",
      "BACS details:",
      "Account: Harbour Freight Ltd",
      "Account no.: 12345678",
      "Sort code: 20-00-00",
    ].join("\n")
    expect(findPayee(text)).toEqual({ name: "Harbour Freight Ltd", at: "bank" })
  })

  it("falls back to the letterhead when the bank block names nobody", () => {
    const text = [
      "Acme Widgets Ltd",
      "Unit 4",
      "Total due 1,350.65 EUR",
      "IBAN: DE89 3704 0044 0532 0130 00",
    ].join("\n")
    expect(findPayee(text)).toEqual({ name: "Acme Widgets Ltd", at: "letterhead" })
  })

  it("names nobody when no line reads as a company", () => {
    expect(findPayee("Invoice 42\nTotal 100.00 EUR\nIBAN: DE89 3704 0044 0532 0130 00")).toBeNull()
  })

  it("does not take a bare label or a line of digits", () => {
    const text = [
      "Bank details:",
      "12345678",
      "Sort code:",
      "Example Co. Ltd",
      "IBAN: DE89 3704 0044 0532 0130 00",
    ].join("\n")
    expect(findPayee(text)?.name).toBe("Example Co. Ltd")
  })
})
