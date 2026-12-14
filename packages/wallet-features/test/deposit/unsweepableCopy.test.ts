// @vitest-environment node
import { describe, expect, it } from "vitest"
import { depositAmounts, type SipaDeposit } from "@obsidion/front-core/headless"
import { unsweepableCopy } from "../../src/deposit/unsweepableCopy"

const E18 = 10n ** 18n
const FEE = E18 / 10_000n
const ETH = { unit: "ETH", decimals: 18 }
/** 4 ETH at an address whose row credits at most 3. */
const over = {
  messageSecret: "0x1",
  tokenSymbol: "WETH",
  amountAtomic: `${4n * E18}`,
  fee: `${FEE}`,
}
const words = (nativeEth: boolean, asset?: typeof ETH) =>
  unsweepableCopy(over as SipaDeposit, {
    amounts: depositAmounts(over),
    nativeEth,
    txAmountCap: 3n * E18,
    ...(asset ? { asset } : {}),
  })

describe("an investing asset's deposit no sweep can move", () => {
  it("states the limit it is over in the asset's units, never in dollars", () => {
    expect(words(false, ETH)).toContain(["3.0001", "ETH"].join(" "))
    expect(words(false, ETH)).not.toContain("$")
    expect(words(false)).toContain("$")
  })

  it("reads ether the address wraps as any deposit of the asset, not as ether sent by mistake", () => {
    expect(words(true, ETH)).toBe(words(false, ETH))
    expect(words(true)).not.toBe(words(false))
  })
})
