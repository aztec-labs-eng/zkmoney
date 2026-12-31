/** What a withdrawal on the `MultiStepExecutor` pays its recipient. */
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core/headless"
import { fmt } from "../../src/fmt"
import copy from "../../src/withdraw/unswappableCopy.copy"
import { payoutTokens } from "../../src/withdraw/unswappableCopy"

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: `0x${"dd".repeat(20)}` as Address,
  recipientProvenance: "saved-recipient",
  amount: "11",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "finalizing_l1",
  startTime: 0,
  swapOutput: "USDC",
  ...patch,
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
