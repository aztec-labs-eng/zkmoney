import { describe, expect, it } from "vitest"

import { findPayee } from "../payee"

describe("the payee a document names", () => {
  it("is the company over the bank block", () => {
    const text = [
      "Invoice RE0007",
      "For our services we kindly request the following payment.",
      "Some Client Limited",
      "10 Example Street",
      "Nordwind GmbH",
      "Landesbank Berlin - Berliner Sparkasse",
      "IBAN: DE89 3704 0044 0532 0130 00",
      "BIC: COBADEFFXXX",
    ].join("\n")
    expect(findPayee(text)).toEqual({ name: "Nordwind GmbH", at: "bank", kind: "business" })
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
    expect(findPayee(text)).toEqual({ name: "Harbour Freight Ltd", at: "bank", kind: "business" })
  })

  it("falls back to the letterhead when the bank block names nobody", () => {
    const text = [
      "Acme Widgets Ltd",
      "Unit 4",
      "Total due 1,350.65 EUR",
      "IBAN: DE89 3704 0044 0532 0130 00",
    ].join("\n")
    expect(findPayee(text)).toEqual({
      name: "Acme Widgets Ltd",
      at: "letterhead",
      kind: "business",
    })
  })

  it("reads a continental address under the letterhead", () => {
    const text = [
      "Nordwind GmbH",
      "Musterstrasse 12",
      "10115 Berlin",
      "info@nordwind.example",
      "Invoice RE0001",
      "Nordwind GmbH",
      "Some Bank",
      "IBAN: DE89 3704 0044 0532 0130 00",
    ].join("\n")
    expect(findPayee(text)).toEqual({
      name: "Nordwind GmbH",
      at: "bank",
      kind: "business",
      address: { streetLine1: "Musterstrasse 12", city: "Berlin", postalCode: "10115" },
    })
  })

  it("reads a British address with the town on its own line", () => {
    const text = [
      "Harbour Freight Ltd",
      "Unit 4, Quay Road",
      "Bristol",
      "BS1 4DJ",
      "T: 0117 000 0000",
      "Account: Harbour Freight Ltd",
      "Account no.: 12345678",
      "Sort code: 20-00-00",
    ].join("\n")
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "Unit 4, Quay Road",
      city: "Bristol",
      postalCode: "BS1 4DJ",
      country: "GBR",
    })
  })

  it("splits a block drawn on one line into the name and the address", () => {
    const text = [
      "INVOICE",
      "Northwind LLP 20 Quay Street Bristol BS1 4DJ United Kingdom",
      "Invoice Date 17 Jun 2026",
    ].join("\n")
    expect(findPayee(text)).toEqual({
      name: "Northwind LLP",
      at: "letterhead",
      kind: "business",
      address: {
        streetLine1: "20 Quay Street",
        city: "Bristol",
        postalCode: "BS1 4DJ",
        country: "GBR",
      },
    })
  })

  it("passes over the customer's block and over words that only look like legal forms", () => {
    const text = [
      "Tax Invoice",
      "Bill to",
      "SOME CUSTOMER LIMITED",
      "1 High Street",
      "as billing@example.com will no longer be monitored",
      "Harbour Freight Ltd",
      "Unit 4, Quay Road",
    ].join("\n")
    expect(findPayee(text)?.name).toBe("Harbour Freight Ltd")
  })

  it("takes a sole trader's name when a street sits under it", () => {
    const text = [
      "Jane Example",
      "18 Quay Road, Bristol",
      "jane@example.com",
      "INVOICE",
      "Issued To: Name: Some Customer",
      "Total €5.00",
      "IBAN: DE89 3704 0044 0532 0130 00",
    ].join("\n")
    expect(findPayee(text)).toEqual({
      name: "Jane Example",
      at: "letterhead",
      kind: "individual",
      address: { streetLine1: "18 Quay Road", city: "Bristol" },
    })
  })

  it("reads a street and town on one line with no postcode", () => {
    const text = ["Harbour Freight Ltd", "4 Wharf House, Quay Road,Bristol", "T: 0117"].join("\n")
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "4 Wharf House",
      streetLine2: "Quay Road",
      city: "Bristol",
    })
  })

  it("reads a one-line British address under the name, commas and all", () => {
    const text = ["Harbour Freight Ltd", "Unit 4, Quay Road, Bristol, BS1 4DJ", "T: 0117"].join(
      "\n",
    )
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "Unit 4",
      streetLine2: "Quay Road",
      city: "Bristol",
      postalCode: "BS1 4DJ",
      country: "GBR",
    })
  })

  it("reads an Irish block with the district on the town and an Eircode last", () => {
    const text = [
      "Nordwind Ltd",
      "2 Harbour Square",
      "Dublin 2",
      "D01 F5P2",
      "VAT IE1234567X",
    ].join("\n")
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "2 Harbour Square",
      city: "Dublin 2",
      postalCode: "D01 F5P2",
      country: "IRL",
    })
  })

  it("reads a US block with the state and the ZIP on the last line", () => {
    const text = ["Acme Widgets Inc.", "500 Main Street", "Suite 210", "Austin, TX 78701"].join(
      "\n",
    )
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "500 Main Street",
      streetLine2: "Suite 210",
      city: "Austin",
      state: "TX",
      postalCode: "78701",
      country: "USA",
    })
  })

  it("reads a US address drawn on the letterhead line", () => {
    const text = ["Acme Widgets Inc. 500 Main Street, Austin, TX 78701", "Invoice 12"].join("\n")
    expect(findPayee(text)).toEqual({
      name: "Acme Widgets Inc.",
      at: "letterhead",
      kind: "business",
      address: {
        streetLine1: "500 Main Street",
        city: "Austin",
        state: "TX",
        postalCode: "78701",
        country: "USA",
      },
    })
  })

  it("carries no address when nothing under the name reads as one", () => {
    const text = ["Acme Widgets Ltd", "www.acme.example", "Total due 1,350.65 EUR"].join("\n")
    expect(findPayee(text)).toEqual({
      name: "Acme Widgets Ltd",
      at: "letterhead",
      kind: "business",
    })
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

describe("the shapes a letterhead takes", () => {
  it("reads a footer drawn on one line between stars", () => {
    const text = [
      "Harbour Freight GbR * Quay Road 12 * 20457 Hamburg * Tel. 040 000",
      "Invoice 1",
    ].join("\n")
    expect(findPayee(text)).toEqual({
      name: "Harbour Freight GbR",
      at: "letterhead",
      kind: "business",
      address: { streetLine1: "Quay Road 12", city: "Hamburg", postalCode: "20457" },
    })
  })

  it("cuts the second column of a flattened two-column letterhead", () => {
    const text = [
      "Nordwind GmbH & Co. KG Volksbank Nord",
      "Hafenstrasse 12 IBAN DE89 3704 0044 0532 0130 00",
      "20457 Hamburg Bic GENODEF1XXX",
      "Steuernr.: 12/345/67890",
    ].join("\n")
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "Hafenstrasse 12",
      city: "Hamburg",
      postalCode: "20457",
    })
  })

  it("reads the code and the town before the street, as an Austrian letterhead prints them", () => {
    const text = ["Nordwind Austria GmbH, A-1030 Wien, Postfach 12", "Rechnung 7"].join("\n")
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "Postfach 12",
      city: "Wien",
      postalCode: "1030",
    })
  })

  it("skips a blank line under the name", () => {
    const text = [
      "MUSTERLIEFERANT GMBH",
      "",
      "BAHNHOFSTRASSE 12",
      "20457 HAMBURG",
      "USt-IdNr : DE123",
    ].join("\n")
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "BAHNHOFSTRASSE 12",
      city: "HAMBURG",
      postalCode: "20457",
    })
  })

  it("knows the smaller legal forms", () => {
    expect(findPayee("Eierhof Nordwind GbR\nInvoice 1")?.name).toBe("Eierhof Nordwind GbR")
    expect(findPayee("Nordwind e.K.\nInvoice 1")?.name).toBe("Nordwind e.K.")
    expect(findPayee("Nordwind S.L.\nInvoice 1")?.name).toBe("Nordwind S.L.")
  })
})

describe("more letterhead shapes", () => {
  it("reads a sole trader's one-line address with the postcode as its own part", () => {
    const text = [
      "Jane Example",
      "4 Wharf House, Quay Road,Bristol, BS1 4DJ",
      "jane@example.com",
      "INVOICE",
    ].join("\n")
    expect(findPayee(text)).toEqual({
      name: "Jane Example",
      at: "letterhead",
      kind: "individual",
      address: {
        streetLine1: "4 Wharf House",
        streetLine2: "Quay Road",
        city: "Bristol",
        postalCode: "BS1 4DJ",
        country: "GBR",
      },
    })
  })

  it("reads a British block with the county under the town, beside a column of invoice fields", () => {
    const text = [
      "Harbour Freight Ltd INVOICE",
      "4 Wharf House",
      "Bristol INVOICE NUMBER HF1001",
      "Avon INVOICE DATE 01/02/2026",
      "BS1 4DJ INVOICE PERIOD June",
      "V.A.T No:",
    ].join("\n")
    expect(findPayee(text)?.address).toEqual({
      streetLine1: "4 Wharf House",
      city: "Bristol",
      state: "Avon",
      postalCode: "BS1 4DJ",
      country: "GBR",
    })
  })

  it("reads a Dutch block and a US last line that names the country", () => {
    expect(
      findPayee(["Nordwind B.V.", "Kade 12", "1012 AB Amsterdam", "Nederland"].join("\n"))?.address,
    ).toEqual({
      streetLine1: "Kade 12",
      city: "Amsterdam",
      postalCode: "1012 AB",
      country: "NLD",
    })
    expect(
      findPayee(["Acme Widgets Inc.", "500 Main Street", "Seattle, WA 98101-1234, US"].join("\n"))
        ?.address,
    ).toEqual({
      streetLine1: "500 Main Street",
      city: "Seattle",
      state: "WA",
      postalCode: "98101-1234",
      country: "USA",
    })
  })

  it("does not take the bank on the account line, or a street as a person, or a heading's AS", () => {
    const bank =
      "Sort Code: 20-00-00 Account No: 12345678 Bank: Lloyds Bank plc\nHarbour Freight Ltd\n"
    expect(findPayee(bank)?.name).toBe("Harbour Freight Ltd")
    expect(findPayee("Orchard Lane\nBristol, BS1 4DJ\nInvoice 1")).toBeNull()
    expect(
      findPayee(
        "PLEASE MAKE REMITTANCE BY BANK USING THE BOOKING NO AS REFERENCE\nAccount Name : UPX UK LTD",
      )?.name,
    ).toBe("UPX UK LTD")
  })
})
