import { describe, expect, it, vi } from "vitest"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"

vi.mock("../../../src/config/env", () => ({ getConfig: () => ({}) }))

const { belowFloorCost, bridgeFloor } = await import("../../../src/features/withdraw/bridgeOut")

describe("belowFloorCost", () => {
  it("reads the escrow relayer tip the SDK names, in DAI", () => {
    const e = new Error(
      "relayerTip (4200000000000000000) must be below the escrow funding of amount - proverTip - withdrawalFee - withdrawalRelayerTip (2600000000000000000)",
    )
    expect(belowFloorCost(e)).toBe(4_200_000_000_000_000_000n)
  })

  it("scales Across's own refusals from its 6-decimal input to DAI", () => {
    expect(
      belowFloorCost(
        new Error(
          "the deposit at the swap floor (900000) is below the Across minDeposit (1411276)",
        ),
      ),
    ).toBe(1_411_276n * 10n ** 12n)
    expect(
      belowFloorCost(
        new Error(
          "the deposit at the swap floor (300000) must be above acrossFee (352978), or the escrow reverts",
        ),
      ),
    ).toBe(352_978n * 10n ** 12n)
    expect(
      belowFloorCost(
        new Error(
          "Across suggested-fees returned 400: Bridge amount 3000000 is too low to cover bridge fees 3313944",
        ),
      ),
    ).toBe(3_313_944n * 10n ** 12n)
  })

  it("leaves any other failure alone", () => {
    expect(belowFloorCost(new Error("Across has no route there"))).toBeUndefined()
  })
})

describe("bridgeFloor", () => {
  it("adds the withdrawal's fee, relayer tip and prover tip to the bridge's cost", () => {
    expect(bridgeFloor({ withdrawalFee: 10n, proverTip: 5n }, 100n)).toBe(
      115n + WITHDRAW_RELAYER_TIP,
    )
  })
})
