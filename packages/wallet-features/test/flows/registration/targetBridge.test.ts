/**
 * A bridge-in to a registration's address waits while anything holds the address back. It lands the
 * whole ask in the landing coin, and enough over a floor the ask does not clear that the swap into
 * the settlement coin still covers it.
 */
import { describe, expect, it } from "vitest"
import {
  coinFloor,
  targetBridge,
  targetHeldBack,
} from "../../../src/flows/registration/targetBridge"

const E18 = 10n ** 18n
const ask = { ask: 10n * E18, fee: 5n * E18, floor: 6n * E18 }

describe("targetBridge", () => {
  it.each([
    ["the ask over a floor it clears", ask, { amount: "10", fee: "5" }],
    [
      "the ask rounded up to the cent",
      { ...ask, ask: 10n * E18 + 1n },
      { amount: "10.01", fee: "5" },
    ],
    [
      "what a swap needs to settle a floor equal to the ask",
      { ...ask, floor: ask.ask },
      { amount: "10.11", fee: "5" },
    ],
  ])("lands %s", (_, target, landing) => {
    expect(targetBridge(target, 18)).toEqual(landing)
  })

  it.each([
    ["an unpriced ask", { fee: ask.fee }],
    ["an unpriced fee", { ask: ask.ask }],
  ])("lands nothing for %s", (_, target) => {
    expect(targetBridge(target, 18)).toBeUndefined()
  })
})

describe("coinFloor", () => {
  it.each([
    ["the floor itself for a coin the sweep keeps", false, 10n * E18],
    ["the floor its swap needs, up to the cent, for a coin it swaps", true, 1011n * 10n ** 16n],
  ])("is %s", (_, swapped, floor) => {
    expect(coinFloor(10n * E18, swapped, 18)).toBe(floor)
  })
})

describe("targetHeldBack", () => {
  const address = { address: `0x${"5a".repeat(20)}`, name: "demo" } as const
  it.each([
    ["an address nothing holds back, short of the ask", { address, ...ask, held: 3n * E18 }, false],
    [
      "an address a payment may still land at",
      { address: { ...address, sending: true }, ...ask },
      true,
    ],
    [
      "an address waiting on its broadcast",
      { address: { ...address, withheld: true }, ...ask },
      true,
    ],
    ["an address on paused registrations", { address: { ...address, paused: true }, ...ask }, true],
    ["an address that holds the ask", { address, ...ask, held: ask.ask }, true],
  ])("holds back %s: %s", (_, target, held) => {
    expect(targetHeldBack(target)).toBe(held)
  })
})
