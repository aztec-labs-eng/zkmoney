/** How a bank number is typed: its separators appear as its groups fill, and its pattern shows. */
import { expect, it } from "vitest"
import { bankEntry, bankFieldText, typeBankField } from "../../../src/flows/payDetails/bankEntry"

const sortCode = bankEntry("sortCode", "gb", "GB")!

/** Types `keys` one at a time at the end of the field, as a person does. */
const type = (entry: NonNullable<ReturnType<typeof bankEntry>>, keys: string, from = "") =>
  [...keys].reduce((was, key) => typeBankField(entry, was, was + key, was.length + 1).text, from)

it("adds a sort code's dashes as its pairs fill, and shows its pattern", () => {
  expect(sortCode.placeholder).toBe("##-##-##")
  expect(type(sortCode, "11")).toBe("11-")
  expect(type(sortCode, "112233")).toBe("11-22-33")
  expect(type(sortCode, "1122334")).toBe("11-22-33")
  expect(type(sortCode, "1a-1")).toBe("11-")
})

it("takes a typed dash or a pasted number the same way", () => {
  expect(type(sortCode, "11-22-33")).toBe("11-22-33")
  expect(typeBankField(sortCode, "", "01 02 03", 8)).toEqual({ text: "01-02-03", caret: 8 })
})

it("deletes the digit before a dash it backs over, and keeps the caret where it was", () => {
  expect(typeBankField(sortCode, "11-", "11", 2)).toEqual({ text: "1", caret: 1 })
  expect(typeBankField(sortCode, "11-22-33", "11-2-33", 3)).toEqual({ text: "11-23-3", caret: 3 })
  expect(typeBankField(sortCode, "11-22-3", "11-922-3", 4)).toEqual({ text: "11-92-23", caret: 4 })
})

it("lays out a BSB, a New Zealand account and an IBAN as their banks print them", () => {
  expect(bankEntry("bsb", "au", "AU")!.placeholder).toBe("###-###")
  expect(bankFieldText(bankEntry("bsb", "au", "AU"), "062000")).toBe("062-000")
  const nz = bankEntry("account", "nz", "NZ")!
  expect(nz.placeholder).toBe("##-####-#######-##")
  expect(bankFieldText(nz, "123456789012345")).toBe("12-3456-7890123-45")
  expect(bankFieldText(nz, "1234567890123456")).toBe("12-3456-7890123-456")
  const iban = bankEntry("iban", "iban", "GB")!
  expect(iban.placeholder?.split(" ")).toEqual(["GB##", "####", "####", "####", "####", "##"])
  const typed = type(iban, "gb82west12345698765432")
  expect(typed.split(" ")).toEqual(["GB82", "WEST", "1234", "5698", "7654", "32"])
})

it("shows a fixed-length number's pattern, and leaves free text and a Czech account alone", () => {
  expect(bankEntry("routing", "us", "US")!.placeholder).toBe("#########")
  expect(bankEntry("account", "us", "US")!.placeholder).toBeUndefined()
  expect(type(bankEntry("bic", "iban", "DE")!, "deutdeff")).toBe("DEUTDEFF")
  expect(bankEntry("account", "czLocal", "CZ")).toBeUndefined()
  expect(bankEntry("bankName", "sg", "SG")).toBeUndefined()
  expect(bankEntry("details", "local", "AQ")).toBeUndefined()
})
