// @vitest-environment node
/** A manual sweep reads the row of the token it sweeps, and scales a swap input into that row's token units. */
import { describe, expect, it } from "vitest"
import {
  MAINNET_DAI,
  MAINNET_USDC,
  mainnetTokens,
  ROW_DAI,
  ROW_USDC,
  twoRowTokens,
} from "./support/depositTokens"

const { sweepRowOf } = await import("../src/features/deposit/sipaSweep")

describe("a manual sweep's row", () => {
  it("reads the token's own row, unscaled, for a row token", () => {
    expect(sweepRowOf(twoRowTokens(), ROW_USDC)).toEqual({
      rowToken: ROW_USDC,
      decimals: 6,
      balanceScale: 1n,
    })
    expect(sweepRowOf(twoRowTokens(), ROW_DAI)?.rowToken).toBe(ROW_DAI)
  })

  it("reads a swap input's row and scales it into the row token's units", () => {
    expect(sweepRowOf(mainnetTokens(), MAINNET_USDC)).toEqual({
      rowToken: MAINNET_DAI,
      decimals: 6,
      balanceScale: 10n ** 12n,
    })
  })

  it("has no row for a token the table does not list", () => {
    expect(sweepRowOf(twoRowTokens(), `0x${"ee".repeat(20)}`)).toBeUndefined()
  })
})
