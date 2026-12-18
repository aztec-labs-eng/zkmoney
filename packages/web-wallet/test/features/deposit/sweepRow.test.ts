// @vitest-environment node
/** A manual sweep reads the row of the token it sweeps, and scales a swap input into that row's token units. */
import { describe, expect, it } from "vitest"
import {
  MAINNET_DAI,
  MAINNET_USDC,
  mainnetTokens,
  ROW_DAI,
  ROW_USDC,
  tokenOption,
  twoRowTokens,
} from "../../support/depositTokens"
import { zeroAddress, type Address } from "viem"

const MAINNET_WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as Address
const ETH_MARKER = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" as Address

const { recordedSweepRow, sweepRowOf } = await import("@obsidion/front-core")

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

  it("reads ETH, by the zero address or the route's marker, on the WETH row it wraps into", () => {
    const weth = tokenOption("WETH", MAINNET_WETH)
    const tokens = {
      options: [weth, tokenOption("ETH", ETH_MARKER, 18, MAINNET_WETH)],
      offered: [weth],
      settlement: weth,
    }
    for (const eth of [zeroAddress, ETH_MARKER])
      expect(sweepRowOf(tokens, eth)).toEqual({
        rowToken: MAINNET_WETH,
        decimals: 18,
        balanceScale: 1n,
      })
  })

  it("has no row for a token the table does not list", () => {
    expect(sweepRowOf(twoRowTokens(), `0x${"ee".repeat(20)}`)).toBeUndefined()
  })
})

describe("a manual sweep's row in the table its address was made under", () => {
  const decimals: Record<string, number> = {
    [MAINNET_DAI.toLowerCase()]: 18,
    [MAINNET_USDC.toLowerCase()]: 6,
    [ROW_USDC.toLowerCase()]: 6,
  }
  const decimalsOf = async (token: Address) => decimals[token.toLowerCase()]!

  it("reads a row token's own row, whether or not the current table lists it", async () => {
    expect(await recordedSweepRow(11155111, ROW_USDC, decimalsOf)).toEqual({
      rowToken: ROW_USDC,
      decimals: 6,
      balanceScale: 1n,
    })
    expect((await recordedSweepRow(1, MAINNET_DAI, decimalsOf)).rowToken).toBe(MAINNET_DAI)
  })

  it("reads mainnet ETH, by either name, on the WETH row without reading the marker's decimals", async () => {
    const weth = async (token: Address) => {
      if (token.toLowerCase() !== MAINNET_WETH.toLowerCase()) throw new Error("no ERC-20 here")
      return 18
    }
    for (const eth of [zeroAddress, ETH_MARKER])
      expect(await recordedSweepRow(1, eth, weth)).toEqual({
        rowToken: MAINNET_WETH.toLowerCase(),
        decimals: 18,
        balanceScale: 1n,
      })
  })

  it("reads a swap input's row from the chain's swap rule and scales it", async () => {
    const row = await recordedSweepRow(1, MAINNET_USDC, decimalsOf)
    expect(row.rowToken.toLowerCase()).toBe(MAINNET_DAI.toLowerCase())
    expect(row).toMatchObject({ decimals: 6, balanceScale: 10n ** 12n })
  })
})
