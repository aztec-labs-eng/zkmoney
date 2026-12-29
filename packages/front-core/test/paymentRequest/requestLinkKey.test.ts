import { expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { requestLinkKey } from "../../src/core/paymentRequest/requestLinkKey"

const SECRET = new Fr(0x1234n)
const ROLLUP = "0xE37A2663Cc9c119BA41572C40fAb0bbb23a5402f"
const seedOf = (rollup: string, index: number) =>
  Buffer.from(requestLinkKey(SECRET, rollup, index).seed).toString("hex")

// A changed derivation strands every link already published: no device finds it again.
it("derives the seed every published request link is under", () => {
  expect([0, 1].map((index) => seedOf(ROLLUP, index))).toEqual([
    "427fe0c00a7c855d2fc946849e1e8a69",
    "b19ce6d1d904fdd037b89cdb426f0ca5",
  ])
})

it("never repeats a link on another rollup, where the count starts over", () => {
  expect(seedOf("0x" + "11".repeat(20), 0)).not.toBe(seedOf(ROLLUP, 0))
})

it("derives the same key however the rollup's address is cased", () => {
  expect(seedOf(ROLLUP.toLowerCase(), 0)).toBe(seedOf(ROLLUP, 0))
})

it("refuses a rollup that is not an address, whose links no device could find", () => {
  expect(() => seedOf("", 0)).toThrow(expect.objectContaining({ code: "invariant" }))
})
