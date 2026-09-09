import { describe, expect, it } from "vitest"
import { payoutInBody } from "../src/payout"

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
