import { describe, expect, it } from "vitest"
import { completePayout, payoutInBody } from "../src/payout"

describe("a UK remittance block", () => {
  const block =
    "Please pay by bank transfer.\n" +
    "Account name: Streets Steele Limited\n" +
    "Account number: 12345678\n" +
    "Sort code: 20-00-00\n"

  it("reads the pair", () => {
    expect(payoutInBody(block)?.ukAccount).toEqual({
      accountNumber: "12345678",
      sortCode: "20-00-00",
    })
  })

  it("takes a sort code however it is printed", () => {
    for (const printed of ["20-00-00", "20 00 00", "200000"]) {
      const body = block.replace("20-00-00", printed)
      expect(payoutInBody(body)?.ukAccount?.sortCode).toBe("20-00-00")
    }
  })

  // The banks pad, and so does everything downstream, so one form goes on the wire.
  it("pads a short account number the way the banks do", () => {
    expect(payoutInBody(block.replace("12345678", "123456"))?.ukAccount?.accountNumber).toBe(
      "00123456",
    )
  })

  // Half a destination is not a destination: a sort code alone routes to a branch.
  it("refuses a sort code with no account number", () => {
    expect(payoutInBody("Sort code: 20-00-00\n")).toBeNull()
  })

  it("refuses an account number with no sort code", () => {
    expect(payoutInBody("Account number: 12345678\n")).toBeNull()
  })

  // A body that answers the same label twice says two things, so it says nothing.
  it("refuses two different sort codes", () => {
    expect(payoutInBody(`${block}Sort code: 30-00-00\n`)).toBeNull()
  })
})

describe("both destinations on one invoice", () => {
  it("pays the pair for a GBP invoice and the IBAN otherwise", () => {
    const hints = payoutInBody(
      "Account name: Acme Widgets Ltd\nAddress: Unit 4\nCity: Bristol\n" +
        "IBAN: GB33BUKB20201555555555\nAccount number: 55555555\nSort code: 20-20-15\n",
    )!
    expect(completePayout(hints, {}, "GBP")?.ukAccount?.accountNumber).toBe("55555555")
    expect(completePayout(hints, {}, "GBP")?.iban).toBeUndefined()
    expect(completePayout(hints, {}, "EUR")?.iban?.value).toBe("GB33BUKB20201555555555")
    expect(completePayout(hints)?.iban?.value).toBe("GB33BUKB20201555555555")
  })

  it("reads each without the other's label stealing it", () => {
    const body =
      "Account name: Streets Steele Limited\n" +
      "IBAN: GB33BUKB20201555555555\n" +
      "Account number: 55555555\n" +
      "Sort code: 20-20-15\n"
    const hints = payoutInBody(body)
    expect(hints?.iban?.value).toBe("GB33BUKB20201555555555")
    expect(hints?.ukAccount).toEqual({ accountNumber: "55555555", sortCode: "20-20-15" })
  })
})

/*
 * The remittance block as a PDF prints it: a table with the label in one cell and the value in the
 * next, and no punctuation anywhere in it. Flattening the page gives one line per row.
 */
describe("a remittance block with no colons in it", () => {
  const table =
    "Payment details\n" +
    "Account name Harbour Freight Ltd\n" +
    "Sort code 20-00-00\n" +
    "Account number 12345678\n" +
    "IBAN GB33BUKB20201555555555\n"

  it("reads the destination out of the table", () => {
    const hints = payoutInBody(table)
    expect(hints?.ukAccount).toEqual({ accountNumber: "12345678", sortCode: "20-00-00" })
    expect(hints?.iban?.value).toBe("GB33BUKB20201555555555")
    expect(hints?.accountName).toBe("Harbour Freight Ltd")
  })

  it("reads a label the table qualifies", () => {
    const body = table.replace("Account number", "Bank account number")
    expect(payoutInBody(body)?.ukAccount?.accountNumber).toBe("12345678")
  })

  // Space alone introduces a value only at the head of a line. Prose still has to punctuate, or
  // every sentence mentioning an account number names one.
  it("does not take a number out of a sentence", () => {
    const body = "Sort code 20-00-00\nPlease quote account number 12345678 in the reference\n"
    expect(payoutInBody(body)).toBeNull()
  })

  it("still reads a label mid-line when it is punctuated", () => {
    const body = "Please pay to IBAN: GB33BUKB20201555555555 quoting the invoice number\n"
    expect(payoutInBody(body)?.iban?.value).toBe("GB33BUKB20201555555555")
  })

  // The IBAN still stands: it is the destination, and the pair that contradicts itself is not.
  it("drops the pair a table answers twice and keeps the IBAN", () => {
    const hints = payoutInBody(`${table}Sort code 30-00-00\n`)
    expect(hints?.ukAccount).toBeUndefined()
    expect(hints?.iban?.value).toBe("GB33BUKB20201555555555")
  })

  /*
   * An IBAN ends where its country says it ends. Read as the longest run whose check digits hold,
   * the words behind one in a line of prose join it whenever they happen to pass mod-97, which is
   * a payment to an account nobody printed.
   */
  it("reads the bank's name and the BIC, and not a field a bank label goes on to name", () => {
    const body =
      "Bank: Harbour Bank plc\nBank account number: 12345678\nSort code: 20-00-00\n" +
      "BIC/SWIFT: HBUKGB4B\nAccount name: Harbour Freight Ltd\n"
    const hints = payoutInBody(body)
    expect(hints?.bankName).toBe("Harbour Bank plc")
    expect(hints?.bic).toBe("HBUKGB4B")
    expect(hints?.ukAccount).toEqual({ accountNumber: "12345678", sortCode: "20-00-00" })
    expect(
      payoutInBody("Bankverbindung: Nordbank\nIBAN: DE89 3704 0044 0532 0130 00\n")?.bankName,
    ).toBe("Nordbank")
  })

  it("takes the bank named on its own line above the account", () => {
    const body =
      "Nordwind GmbH\nLandesbank Berlin - Berliner Sparkasse\nIBAN: DE89 3704 0044 0532 0130 00\nBIC: BELADEBEXXX\n"
    expect(payoutInBody(body)?.bankName).toBe("Landesbank Berlin - Berliner Sparkasse")
    // The holder's own line above the account is not a bank.
    expect(
      payoutInBody("Nordwind GmbH\nIBAN: DE89 3704 0044 0532 0130 00\n")?.bankName,
    ).toBeUndefined()
  })

  it("reads a bare IBAN label mid-line, and one whose value wrapped to the next line", () => {
    expect(
      payoutInBody("Bank BIC BUKBGB22 IBAN GB33 BUKB 2020 1555 5555 55 Ref 42\n")?.iban?.value,
    ).toBe("GB33BUKB20201555555555")
    expect(
      payoutInBody("Bankverbindung: IBAN\nGB33BUKB20201555555555, BIC BUKBGB22\n")?.iban?.value,
    ).toBe("GB33BUKB20201555555555")
  })

  it("joins the group of an IBAN a page wrapped onto the next line", () => {
    const body = "IBAN: DE89 3704 0044 0532 0130\n00\nBIC: COBADEFFXXX\n"
    expect(payoutInBody(body)?.iban?.value).toBe("DE89370400440532013000")
    // The next line was not the IBAN's, and the check digits say so.
    expect(payoutInBody("IBAN: DE89 3704 0044 0532 0130\nBIC: COBADEFFXXX\n")?.iban).toBeUndefined()
  })

  it("ends an IBAN at its country's length, not at the end of the line", () => {
    const body = "IBAN: GB33BUKB20201555555555 QUOTING THE INVOICE\n"
    expect(payoutInBody(body)?.iban?.value).toBe("GB33BUKB20201555555555")
  })
})
