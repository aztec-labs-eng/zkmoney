import assert from "node:assert/strict"
import { test } from "node:test"
import {
  dollars,
  exactDollars,
  coinAmount,
  feeDollars,
  grouped,
  maxAmount,
  signed,
  splitCents,
} from "../../../src/logic/amount/amount.ts"

const cases: [what: string, atomic: string, decimals: number, shown: string][] = [
  ["a balance in an 18-decimal token", "25750000000000000000", 18, "$25.75"],
  ["nothing", "0", 18, "$0.00"],
  ["less than a cent", "9999999999999999", 18, "$0.00"],
  [
    "a figure just under the next cent, which is not rounded up",
    "1999999999999999999",
    18,
    "$1.99",
  ],
  ["thousands", "1234567890000000000000000", 18, "$1,234,567.89"],
  [
    "more dollars than a number holds exactly",
    `9007199254740993${"0".repeat(18)}`,
    18,
    "$9,007,199,254,740,993.00",
  ],
  ["a 6-decimal token", "1500000", 6, "$1.50"],
  ["a token with fewer decimals than cents", "125", 1, "$12.50"],
  ["a token with no decimals", "7", 0, "$7.00"],
]

for (const [what, atomic, decimals, shown] of cases) {
  test(`shows ${what} as ${shown}`, () => {
    assert.equal(dollars(atomic, decimals), shown)
  })
}

test("the home page sets a balance's cents apart from its dollars", () => {
  assert.deepEqual(splitCents(dollars("1234567890000000000000000", 18)), {
    whole: "$1,234,567",
    cents: ".89",
  })
  assert.deepEqual(splitCents("$0.00"), { whole: "$0", cents: ".00" })
})

test("names another coin's amount grouped and floored to the cent, with no dollar sign", () => {
  assert.equal(coinAmount("1234567899", 6), "1,234.56")
})

test("MAX types the balance floored to the cent, with no sign or separators", () => {
  assert.equal(maxAmount("1234567899999999999999", 18), "1234.56")
  assert.equal(maxAmount("9999999999999999", 18), "0.00")
  assert.equal(maxAmount("7", 0), "7.00")
})

test("an activity figure rounds half up to the cent and groups no thousands, as the web's rows", () => {
  const cases: [atomic: string, decimals: number, shown: string][] = [
    ["1994999999999999999", 18, "$1.99"],
    ["1995000000000000000", 18, "$2.00"],
    ["1234567890000000000000", 18, "$1234.57"],
    ["125", 1, "$12.50"],
    ["7", 0, "$7.00"],
  ]
  for (const [atomic, decimals, shown] of cases) {
    assert.equal(exactDollars(atomic, decimals), shown, atomic)
  }
})

test("a figure on its own groups its whole dollars in threes, as the claim sheet shows one", () => {
  const cases: [figure: string, shown: string][] = [
    [exactDollars("1234567890000000000000", 18), "$1,234.57"],
    ["+$1234567.00", "+$1,234,567.00"],
    ["$999.99", "$999.99"],
  ]
  for (const [figure, shown] of cases) assert.equal(grouped(figure), shown, figure)
})

test("rounds a fee up to the cent, so it never reads as less than it is", () => {
  assert.equal(feeDollars("104900", 6), "$0.11")
  assert.equal(feeDollars("100000", 6), "$0.10")
  assert.equal(feeDollars("7", 0), "$7.00")
})

test("a figure shows the way its money moves the balance: - out of it, + into it", () => {
  assert.equal(signed("$25.00", "out"), "-$25.00")
  assert.equal(signed("$25.00", "in"), "+$25.00")
  assert.equal(signed("$1,234.56", "out"), "-$1,234.56")
  assert.equal(signed("0.5 ETH", "in"), "+0.5 ETH")
  assert.equal(signed("<0.0001 ETH", "out"), "-<0.0001 ETH")
})

test("a figure takes its direction's sign in place of the one it had", () => {
  assert.equal(signed("+$25.00", "out"), "-$25.00")
  assert.equal(signed("-$25.00", "in"), "+$25.00")
  assert.equal(signed("-$25.00", "out"), "-$25.00")
})

test("words that are no figure keep no sign", () => {
  for (const words of ["Any amount", "Detecting…", "", "$••••••"]) {
    assert.equal(signed(words, "in"), words)
    assert.equal(signed(words, "out"), words)
  }
})
