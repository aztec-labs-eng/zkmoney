import { describe, expect, it } from "vitest"
import { defaultGas, GAS_UNIT } from "../../src/withdraw/gasShare"

describe("defaultGas", () => {
  const upTo = (dollars: bigint) => (gas: bigint) => gas <= dollars * GAS_UNIT

  it.each([
    ["$5 when it fits", false, 15n, 5n],
    ["$1 when $5 does not fit", false, 4n, 1n],
    ["none when nothing fits", false, 0n, 0n],
    ["none for an address that holds ETH", true, 15n, 0n],
  ])("starts at %s", (_, hasEth, fits, dollars) => {
    expect(defaultGas(hasEth, upTo(fits))).toBe(dollars * GAS_UNIT)
  })
})
