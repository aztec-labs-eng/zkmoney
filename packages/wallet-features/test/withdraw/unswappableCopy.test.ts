/**
 * What a stuck escrow's exit says it moved: the amount the escrow's recovery logged, in the token
 * it held and at the decimals front-core reads off the record.
 */
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { escrowHeldFigure } from "../../src/withdraw/unswappableCopy"

const burnFields: WithdrawalBurnFields = {
  localId: "wdraw_1",
  recipient: `0x${"dd".repeat(20)}` as Address,
  recipientProvenance: "saved-recipient",
  amount: "11",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "recoverable",
  startTime: 0,
  swapOutput: "USDC",
}
const record = (patch: Partial<WithdrawalBurnFields> = {}): WithdrawalRecord =>
  withdrawalRecord({ ...burnFields, ...patch })

describe("escrowHeldFigure", () => {
  it.each([
    ["1 wei of DAI left after a run", false, 1n, 18, "<0.01 DAI"],
    ["the DAI a release paid", false, 11n * 10n ** 18n, 18, "11 DAI"],
    ["a bridge's refund in its input token", true, 19_889_965n, 6, "19.89 USDC"],
  ])("shows %s", (_, bridgeRefund, atomic, decimals, shown) => {
    expect(escrowHeldFigure(record(), { bridgeRefund }, atomic, decimals)).toBe(shown)
  })
})
