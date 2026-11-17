// @vitest-environment node
/** The floor and decimals a bridge-out quote names. */
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import {
  ACROSS_INPUT_TO_DAI,
  answerFloor,
  bridgeFloor,
  bridgeOutDecimals,
} from "../../../src/core/services/bridge/bridgeOutQuote"

describe("bridgeFloor", () => {
  it("adds the withdrawal's fee, relayer tip and prover tip to the bridge's cost", () => {
    expect(bridgeFloor({ withdrawalFee: 10n, proverTip: 5n }, 100n)).toBe(
      115n + WITHDRAW_RELAYER_TIP,
    )
  })
})

describe("answerFloor", () => {
  it("names a refusal's floor, else the quote's fees, tips and bridge cost", () => {
    const priced = { withdrawalFee: 100n, proverTip: 3n, acrossFee: 2n, tip: { relayerTip: 50n } }
    expect(answerFloor({ below: true, floor: 900n })).toBe(900n)
    expect(answerFloor({ quote: priced as never })).toBe(
      100n + WITHDRAW_RELAYER_TIP + 3n + 50n + 2n * ACROSS_INPUT_TO_DAI,
    )
  })
})

describe("bridgeOutDecimals", () => {
  it.each([
    ["USDC", 8453, 6],
    ["USDC", 56, 18],
    ["USDT", 56, 18],
  ] as const)("lands %s on chain %i in %i decimals", (token, chainId, decimals) => {
    expect(bridgeOutDecimals(token, chainId)).toBe(decimals)
  })
})
