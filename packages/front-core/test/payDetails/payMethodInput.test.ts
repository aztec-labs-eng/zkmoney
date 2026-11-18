import { describe, expect, it } from "vitest"
import {
  nextPayMethodId,
  parsePayMethod,
  PAY_FIELD_MAX,
  type PayMethodInput,
} from "../../src/index.js"

const iban = (fields: Partial<Extract<PayMethodInput, { kind: "iban" }>>): PayMethodInput => ({
  kind: "iban",
  name: "Alex Smith",
  iban: "GB29NWBK60161331926819",
  bic: "",
  ...fields,
})

describe("parsePayMethod", () => {
  it.each<[string, PayMethodInput, object]>([
    [
      "an IBAN typed in lower case with spaces, and its BIC",
      iban({ name: " Alex Smith ", iban: "gb29 nwbk 6016 1331 9268 19", bic: "nwbk gb2l" }),
      { kind: "iban", name: "Alex Smith", iban: "GB29NWBK60161331926819", bic: "NWBKGB2L" },
    ],
    ["an IBAN with no BIC", iban({}), { kind: "iban", iban: "GB29NWBK60161331926819" }],
    [
      "a US routing and account number",
      { kind: "usBank", name: "Alex", routing: "021 000 021", account: "000123456789" },
      { kind: "usBank", routing: "021000021", account: "000123456789" },
    ],
    [
      "other bank details, such as a UK sort code and account number",
      {
        kind: "bank",
        name: "Alex",
        country: "gb",
        details: "Sort code 60-16-13\nAccount 31926819",
      },
      { kind: "bank", country: "GB", details: "Sort code 60-16-13\nAccount 31926819" },
    ],
    [
      "a PayPal email",
      { kind: "paypal", handle: "alex@example.com" },
      { handle: "alex@example.com" },
    ],
    [
      "an Ethereum address in lower case, stored checksummed",
      { kind: "crypto", network: "evm", address: "0x8ba1f109551bd432803012645ac136ddd64dba72" },
      { address: "0x8ba1f109551bD432803012645Ac136ddd64DBA72" },
    ],
    [
      "a SegWit Bitcoin address typed in upper case",
      { kind: "crypto", network: "bitcoin", address: "BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ" },
      { address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq" },
    ],
    [
      "a Solana address",
      {
        kind: "crypto",
        network: "solana",
        address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
      },
      { network: "solana" },
    ],
  ])("takes %s", (_, input, method) => {
    const parsed = parsePayMethod(4, input)
    expect(parsed).toMatchObject({ method: { id: 4, ...method } })
  })

  it.each<[string, PayMethodInput, object]>([
    [
      "an IBAN whose check digits are wrong",
      iban({ iban: "GB28NWBK60161331926819" }),
      { iban: "invalid" },
    ],
    ["a malformed BIC", iban({ bic: "NWBK" }), { bic: "invalid" }],
    ["an empty name", iban({ name: "  " }), { name: "required" }],
    [
      "a routing number whose checksum is wrong",
      { kind: "usBank", name: "Alex", routing: "021000022", account: "12ab" },
      { routing: "invalid", account: "invalid" },
    ],
    [
      "a country that is not a two-letter code",
      { kind: "bank", name: "Alex", country: "G1", details: "x" },
      { country: "invalid" },
    ],
    ["a handle with a space", { kind: "revolut", handle: "alex smith" }, { handle: "invalid" }],
    [
      "an Ethereum address with a wrong checksum",
      { kind: "crypto", network: "evm", address: "0x8ba1f109551bD432803012645Ac136ddd64dba72" },
      { address: "invalid" },
    ],
    [
      "an Ethereum address given for Bitcoin",
      { kind: "crypto", network: "bitcoin", address: "0x8ba1f109551bd432803012645ac136ddd64dba72" },
      { address: "invalid" },
    ],
    [
      "a label longer than the record takes",
      { kind: "other", label: "W".repeat(PAY_FIELD_MAX.label + 1), details: "x" },
      { label: "tooLong" },
    ],
  ])("refuses %s", (_, input, problems) => {
    expect(parsePayMethod(1, input)).toEqual({ problems })
  })
})

describe("nextPayMethodId", () => {
  it("counts up from the last id the account gave, and stops after 255", () => {
    expect(
      [undefined, { lastId: 7 }, { lastId: 254 }, { lastId: 255 }].map(nextPayMethodId),
    ).toEqual([1, 8, 255, undefined])
  })
})
