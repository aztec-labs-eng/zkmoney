// @vitest-environment node
import { describe, expect, it } from "vitest"
import type {
  CapacityEligibility,
  DepositTokenOption,
  SpotAsset,
} from "@obsidion/front-core/headless"
import {
  investDepositCoin,
  investDepositHeld,
  investDepositTransition,
  selectInvestDepositLimits,
  selectInvestDepositOutcome,
} from "../../../src/flows/invest/investDeposit"

const E18 = 10n ** 18n
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
const CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"

const coin = (address: string, symbol: string, settlesIn = address): DepositTokenOption =>
  ({
    address,
    symbol,
    decimals: 18,
    settlesIn,
    swapped: settlesIn !== address,
  } as DepositTokenOption)
const asset = (underlying: string) => ({ held: { underlying } } as SpotAsset)

/** A 0.0001 fee under a cap of 3. */
const TERMS = { sweepFeeAtomic: E18 / 10_000n, txAmountCap: 3n * E18 }
const capacity = (availableAtomic: bigint): CapacityEligibility =>
  ({
    kind: "amount-unknown",
    low: false,
    zero: availableAtomic === 0n,
    snapshot: { availableAtomic },
  } as CapacityEligibility)
const CHECKING: CapacityEligibility = { kind: "checking" }

describe("investDepositCoin", () => {
  const options = [
    coin(DAI, "DAI"),
    coin(WETH, "WETH"),
    coin(NATIVE, "ETH", WETH),
    coin(CBBTC, "cbBTC", WBTC),
    coin(WBTC, "WBTC"),
  ]

  it("asks for ether where the address wraps it, else for the asset's own token", () => {
    const sandbox = options.filter((option) => option.address !== NATIVE)

    expect(investDepositCoin({ options }, asset(WETH.toLowerCase()))?.symbol).toBe("ETH")
    expect(investDepositCoin({ options: sandbox }, asset(WETH))?.symbol).toBe("WETH")
    expect(investDepositCoin({ options }, asset(WBTC))?.symbol).toBe("WBTC")
  })

  it("names no coin for an asset no row of the table takes", () => {
    expect(investDepositCoin({ options: [coin(DAI, "DAI")] }, asset(WETH))).toBeUndefined()
  })
})

describe("investDepositHeld", () => {
  it.each([
    ["the asset's token", WETH.toLowerCase(), "5", 5n],
    ["the ether the address wraps", NATIVE, "5", 5n],
    ["another row's coin", DAI, "5", undefined],
    ["nothing", WETH, "0", undefined],
  ])("an address holding %s", (_name, tokenAddress, heldBalance, held) => {
    const record = { tokenAddress: tokenAddress as `0x${string}`, heldBalance }

    expect(investDepositHeld(record, [NATIVE, WETH])).toBe(held)
  })

  it("holds nothing before the rail has a record of the address", () => {
    expect(investDepositHeld(undefined, [WETH])).toBeUndefined()
  })
})

describe("investDepositTransition", () => {
  it("keeps the first funds seen, so a sweep that empties the address does not hide them", () => {
    const seen = investDepositTransition({}, { type: "funded", amount: 5n })

    expect(seen).toEqual({ funded: 5n })
    expect(investDepositTransition(seen, { type: "funded", amount: 9n })).toBe(seen)
  })
})

describe("selectInvestDepositLimits", () => {
  it.each([
    ["the cap and the fee while capacity is unknown", CHECKING, undefined],
    ["what capacity takes now, when that is less", capacity(E18), E18 + TERMS.sweepFeeAtomic],
    ["the whole maximum when capacity takes more", capacity(50n * E18), 3n * E18 + E18 / 10_000n],
    ["nothing now when capacity is spent", capacity(0n), 0n],
  ])("allows %s", (_name, eligibility, now) => {
    expect(selectInvestDepositLimits(TERMS, eligibility)).toEqual({
      max: 3n * E18 + E18 / 10_000n,
      ...(now === undefined ? {} : { now }),
    })
  })

  it("states no limit until the row's terms are read", () => {
    expect(selectInvestDepositLimits(undefined, capacity(E18))).toBeUndefined()
  })
})

describe("selectInvestDepositOutcome", () => {
  const limits = { max: 3n * E18 + E18 / 10_000n, now: E18 }

  it.each([
    ["credits the funds less the fee", E18 / 2n, { arriving: E18 / 2n - E18 / 10_000n }],
    [
      "waits for capacity over what fits now",
      2n * E18,
      {
        problem: "capacity",
        arriving: 2n * E18 - E18 / 10_000n,
      },
    ],
    ["credits nothing over the maximum", 4n * E18, { problem: "limit" }],
    ["promises no credit of funds the fee takes whole", E18 / 10_000n, {}],
  ])("%s", (_name, funded, outcome) => {
    expect(selectInvestDepositOutcome(funded, TERMS, limits)).toEqual(outcome)
  })

  it("names no problem and no credit while the terms are unread", () => {
    expect(selectInvestDepositOutcome(4n * E18, undefined, undefined)).toEqual({})
  })
})
