/**
 * A bridge-in to a registration's address lands the whole ask in the landing coin, never short of it.
 */
import { describe, expect, it } from "vitest"
import { targetBridge } from "../../../src/flows/registration/targetBridge"

const E18 = 10n ** 18n
const USDC = { coin: 6, settlement: 18 }
const ask = { ask: 10n * E18, fee: 5n * E18 }

describe("targetBridge", () => {
  it.each([
    ["the ask to an empty address", { ...ask, held: 0n }, { amount: "10", fee: "5" }],
    [
      "the whole ask to an address that holds part of it",
      { ...ask, held: 3n * E18 },
      { amount: "10", fee: "5" },
    ],
    [
      "an ask rounded up to the landing coin",
      { ask: 10n * E18 + 1n, fee: ask.fee },
      { amount: "10.000001", fee: "5" },
    ],
  ])("lands %s", (_, target, landing) => {
    expect(targetBridge(target, USDC)).toEqual(landing)
  })

  it.each([
    ["an unpriced ask", { fee: ask.fee }],
    ["an unpriced fee", { ask: ask.ask }],
    ["an address that holds the ask", { ...ask, held: ask.ask }],
  ])("lands nothing for %s", (_, target) => {
    expect(targetBridge(target, USDC)).toBeUndefined()
  })
})
