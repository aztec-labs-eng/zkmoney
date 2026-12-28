/**
 * What a stuck escrow's exit says it moved: the amount the escrow's recovery logged, in the token
 * it held and at the decimals front-core reads off the record.
 */
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core/headless"
import { fmt } from "../../src/fmt"
import copy from "../../src/withdraw/unswappableCopy.copy"
import { escrowHeldFigure, payoutTokens } from "../../src/withdraw/unswappableCopy"

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: `0x${"dd".repeat(20)}` as Address,
  recipientProvenance: "saved-recipient",
  amount: "11",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "recoverable",
  startTime: 0,
  swapOutput: "USDC",
  ...patch,
})

describe("escrowHeldFigure", () => {
  it.each([
    ["1 wei of DAI left after a run", false, 1n, 18, "<0.01 DAI"],
    ["the DAI a release paid", false, 11n * 10n ** 18n, 18, "11 DAI"],
    ["a bridge's refund in its input token", true, 19_889_965n, 6, "19.89 USDC"],
  ])("shows %s", (_, bridgeRefund, atomic, decimals, shown) => {
    expect(escrowHeldFigure(record(), { bridgeRefund }, atomic, decimals)).toBe(shown)
  })
})

describe("payoutTokens", () => {
  const payout = { output: "USDC", minOut: "1", nonce: "0x01" } as const
  it.each<[string, Partial<WithdrawalRecord>, string]>([
    ["a swap to ETH", { swapOutput: "ETH" }, "ETH"],
    ["a payout", { swapOutput: undefined, stablecoinPayout: payout }, "USDC"],
    [
      "a payout with a gas share",
      { swapOutput: undefined, stablecoinPayout: { ...payout, daiForGas: "5" } },
      fmt(copy.withGasShare, { output: "USDC" }),
    ],
  ])("names what %s pays", (_, fields, tokens) => {
    expect(payoutTokens(record(fields))).toBe(tokens)
  })
})
