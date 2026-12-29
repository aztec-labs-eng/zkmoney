import { describe, expect, it } from "vitest"
import { nextPayMethodId, parsePayMethod } from "../../src/core/payDetails/payMethodInput"

const bank = (
  country: string,
  format: string,
  fields: Record<string, string>,
  name = "Joe Andrews",
) => parsePayMethod(4, { kind: "bank", country, name, format, fields } as never)

describe("parsePayMethod", () => {
  it("takes a Czech account in its local form, as people write 2000145399/0800", () => {
    expect(bank("CZ", "czLocal", { account: "2000145399", bankCode: "0800" })).toEqual({
      method: {
        id: 4,
        kind: "bank",
        country: "CZ",
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1989
        name: "Joe Andrews",
        format: "czLocal",
        fields: { account: "2000145399", bankCode: "0800" },
      },
    })
  })

  it("takes a Czech account with a prefix and refuses one whose mod-11 check fails", () => {
    expect(bank("CZ", "czLocal", { account: "19-2000145399", bankCode: "0800" })).toHaveProperty(
      "method",
    )
    expect(bank("CZ", "czLocal", { account: "2000145398", bankCode: "0800" })).toEqual({
      problems: { account: "invalid" },
    })
  })

  it("takes an IBAN typed in lower case with spaces, and its BIC, in their electronic form", () => {
    expect(
      bank("DE", "iban", { iban: "de89 3704 0044 0532 0130 00", bic: "cobadeffxxx" }),
    ).toMatchObject({
      method: { format: "iban", fields: { iban: "DE89370400440532013000", bic: "COBADEFFXXX" } },
    })
  })

  it("takes an IBAN with no BIC, and refuses one whose check digits are wrong", () => {
    expect(bank("DE", "iban", { iban: "DE89370400440532013000" })).toMatchObject({
      method: { fields: { iban: "DE89370400440532013000" } },
    })
    expect(bank("DE", "iban", { iban: "DE88370400440532013000" })).toEqual({
      problems: { iban: "invalid" },
    })
  })

  it("takes a UK sort code with dashes and an account number", () => {
    expect(bank("GB", "gb", { sortCode: "60-16-13", account: "31926819" })).toMatchObject({
      method: { fields: { sortCode: "601613", account: "31926819" } },
    })
  })

  it("checks a US routing number, a CLABE and a CBU the way their banks do", () => {
    expect(bank("US", "us", { routing: "021000021", account: "123456789" })).toHaveProperty(
      "method",
    )
    expect(bank("US", "us", { routing: "021000022", account: "123456789" })).toEqual({
      problems: { routing: "invalid" },
    })
    expect(bank("MX", "mx", { clabe: "002010077777777771" })).toHaveProperty("method")
    expect(bank("AR", "ar", { cbu: "2850590940090418135202" })).toEqual({
      problems: { cbu: "invalid" },
    })
  })

  it("takes free text for a country with neither a domestic format nor an IBAN", () => {
    expect(bank("KE", "local", { details: "  Equity Bank, 0123456789 " })).toMatchObject({
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1989
      method: { format: "local", fields: { details: "Equity Bank, 0123456789" } },
    })
  })

  it("refuses a format the country does not use, an unknown country and an empty holder", () => {
    expect(bank("US", "iban", { iban: "DE89370400440532013000" })).toEqual({
      problems: { country: "invalid" },
    })
    expect(bank("XX", "local", { details: "Some bank" })).toEqual({
      problems: { country: "invalid" },
    })
    expect(bank("GB", "gb", { sortCode: "601613", account: "31926819" }, " ")).toEqual({
      problems: { name: "required" },
    })
  })

  it("takes any app handle as typed, trimmed, since apps change what they accept", () => {
    expect(parsePayMethod(2, { kind: "app", app: "revolut", handle: " @joeandrews " })).toEqual({
      method: { id: 2, kind: "app", app: "revolut", handle: "@joeandrews" },
    })
    expect(
      parsePayMethod(2, { kind: "app", app: "paypal", handle: "joe@example.com" }),
    ).toHaveProperty("method")
    const spaced = "joe andrews"
    expect(parsePayMethod(2, { kind: "app", app: "venmo", handle: spaced })).toEqual({
      method: { id: 2, kind: "app", app: "venmo", handle: spaced },
    })
  })

  it("stores an Ethereum address checksummed and refuses one with a wrong checksum", () => {
    const lower = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"
    expect(parsePayMethod(1, { kind: "crypto", network: "evm", address: lower })).toEqual({
      method: {
        id: 1,
        kind: "crypto",
        network: "evm",
        address: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
      },
    })
    expect(
      parsePayMethod(1, {
        kind: "crypto",
        network: "evm",
        address: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD",
      }),
    ).toEqual({ problems: { address: "invalid" } })
  })

  it("stores a SegWit address typed in upper case in lower case, and refuses one for another network", () => {
    const segwit = "BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4"
    expect(
      parsePayMethod(1, { kind: "crypto", network: "bitcoin", address: segwit }),
    ).toMatchObject({ method: { address: segwit.toLowerCase() } })
    expect(
      parsePayMethod(1, {
        kind: "crypto",
        network: "bitcoin",
        address: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
      }),
    ).toEqual({ problems: { address: "invalid" } })
  })

  it("refuses a label longer than the record takes", () => {
    expect(
      parsePayMethod(1, { kind: "other", label: "x".repeat(33), details: "Cash on Friday" }),
    ).toEqual({ problems: { label: "tooLong" } })
  })
})

describe("nextPayMethodId", () => {
  it("counts up from the last id the account gave, and stops after 255", () => {
    expect(nextPayMethodId(undefined)).toBe(1)
    expect(nextPayMethodId({ lastId: 7 })).toBe(8)
    expect(nextPayMethodId({ lastId: 255 })).toBeUndefined()
  })
})
