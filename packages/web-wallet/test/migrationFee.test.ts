/**
 * What a saved migration withdrawal lands: the amount less the burn's tip, the source executor's withdrawal fee, and
 * the new deployment's deposit fee as the relayer swept the arrival in.
 */
import { describe, expect, it } from "vitest"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { migrationAmounts } from "../src/features/migration/migrationFee"

const E18 = 10n ** 18n

describe("migrationAmounts", () => {
  it("takes the tip, the executor fee and the arrival fee off the amount", () => {
    // 85 less the 0.1 tip, the 0.05 executor fee and the 0.25 arrival fee.
    expect(
      migrationAmounts({
        amount: "85",
        rawAmount: (85n * E18).toString(),
        tokenDecimals: 18,
        relayerTip: WITHDRAW_RELAYER_TIP.toString(),
        withdrawalFee: (5n * 10n ** 16n).toString(),
        arrivalFee: (25n * 10n ** 16n).toString(),
      })?.netDisplay,
    ).toBe("84.6")
  })

  it("prices nothing while a fee is missing", () => {
    expect(migrationAmounts({ amount: "85", relayerTip: "1", tokenDecimals: 18 })).toBeUndefined()
  })
})
