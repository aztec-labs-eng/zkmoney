import { RATE_SCALE } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { apyPercent } from "../../../src/flows/savings/apyPercent"

/** A yearly rate of `n` hundredths of a percent, at `RATE_SCALE`. */
const hundredths = (n: bigint) => (n * RATE_SCALE) / 10_000n

describe("apyPercent", () => {
  it.each([
    [hundredths(549n), "5.5%"],
    [hundredths(544n), "5.4%"],
    [0n, "0.0%"],
    [RATE_SCALE, "100.0%"],
  ])("shows %s to the nearest tenth of a percent", (rate, shown) => {
    expect(apyPercent(rate)).toBe(shown)
  })
})
