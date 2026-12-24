// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { AssetPrice } from "@obsidion/front-core/headless"
import { unitsUsd } from "../../../src/flows/token/unitsUsd"

describe("unitsUsd", () => {
  /** $1,729.25 at 8 decimals. */
  const PRICE: AssetPrice = { usd: 172_925_000_000n, at: 100 }
  const E13 = 10n ** 13n

  it.each([
    // The 0.00007 ETH protocol fee at $1,729.25.
    [7n * E13, "$0.12"],
    [50_000n * E13, "$864.62"],
  ])("prices %s wei at the asset's price", (units, usd) => {
    expect(unitsUsd(units, 18, PRICE)).toBe(usd)
  })

  it("names no worth while the price is unread", () => {
    expect(unitsUsd(7n * E13, 18, undefined)).toBeUndefined()
  })
})
