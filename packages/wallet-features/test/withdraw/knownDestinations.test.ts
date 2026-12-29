/** Which known destination the withdraw address step names for a pasted address. */
import { expect, it } from "vitest"
import { knownDestination } from "../../src/withdraw/knownDestinations"

it("names ether.fi when its check recognized the address", () => {
  expect(knownDestination({ etherfi: true })).toBe("etherfi")
})

it("names nothing when no check recognized the address", () => {
  expect(knownDestination({ etherfi: false })).toBeUndefined()
})
