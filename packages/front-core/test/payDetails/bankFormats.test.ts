import { describe, expect, it } from "vitest"
import { bankIban } from "../../src/core/payDetails/bankFormats"

describe("bankIban", () => {
  it("converts a Czech or Slovak account to the IBAN its bank gives it, prefix or not", () => {
    expect(
      bankIban({
        country: "CZ",
        format: "czLocal",
        fields: { account: "19-2000145399", bankCode: "0800" },
      }),
    ).toBe("CZ6508000000192000145399")
    expect(
      bankIban({
        country: "CZ",
        format: "czLocal",
        fields: { account: "2000145399", bankCode: "0800" },
      }),
    ).toBe("CZ7908000000002000145399")
    expect(
      bankIban({
        country: "SK",
        format: "czLocal",
        fields: { account: "19-8742637541", bankCode: "1200" },
      }),
    ).toBe("SK3112000000198742637541")
  })

  it("gives an IBAN account its own IBAN, and no other format one", () => {
    const iban = "DE89370400440532013000"
    expect(bankIban({ country: "DE", format: "iban", fields: { iban } })).toBe(iban)
    expect(
      bankIban({
        country: "GB",
        format: "gb",
        fields: { sortCode: "601613", account: "31926819" },
      }),
    ).toBeUndefined()
  })
})
