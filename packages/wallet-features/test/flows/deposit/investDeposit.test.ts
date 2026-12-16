// @vitest-environment node
import { describe, expect, it } from "vitest"
import type {
  CapacityEligibility,
  DepositTokenOption,
  SipaDeposit,
  SpotAsset,
} from "@obsidion/front-core/headless"
import {
  investDepositCoin,
  investDepositTransition,
  selectInvestDepositFunds,
  selectInvestDepositLimits,
  selectInvestDepositOutcome,
  selectInvestCoins,
} from "../../../src/flows/deposit/investDeposit"
import { bridgeLanding, bridgeOutput, bridgeRoutes } from "../../../src/flows/deposit/bridgeChains"

const E18 = 10n ** 18n
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
const CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7"
const AVALANCHE_WETH = "0x49D5c2BdFfac6CE2BFdB6640F4F80f226bc10bAB"

const coin = (address: string, symbol: string, settlesIn = address): DepositTokenOption =>
  ({
    address,
    symbol,
    decimals: 18,
    settlesIn,
    swapped: settlesIn !== address,
  } as DepositTokenOption)
const PORTAL = "0x1343b7e36e0b1aa3d6682bcb772196e24363e416"
const DAI_PORTAL = "0x00000000000000000000000000000000000da1da"
const asset = (underlying: string) => ({ held: { underlying, portal: PORTAL } } as SpotAsset)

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

describe("selectInvestCoins", () => {
  const options = [coin(DAI, "DAI"), coin(NATIVE, "ETH", WETH), coin(WBTC, "WBTC")]
  const line = (underlying: string, delisted?: true) => ({
    asset: asset(underlying),
    ...(delisted ? { delisted } : {}),
  })
  const symbols = (...args: Parameters<typeof selectInvestCoins>) =>
    selectInvestCoins(...args).map(({ coin }) => coin.symbol)

  it.each([
    ["each listed asset the table takes", [line(WETH), line(WBTC)], [], false, ["ETH", "WBTC"]],
    ["no delisted asset", [line(WETH, true), line(WBTC)], [], false, ["WBTC"]],
    [
      "no coin Wallet already lists",
      [line(WETH), line(WBTC)],
      [{ symbol: "WBTC" }],
      false,
      ["ETH"],
    ],
    ["no asset the table does not take", [line(CBBTC)], [], false, []],
    ["nothing while the account settles its name", [line(WETH)], [], true, []],
  ])("lists %s", (_, lines, offered, settling, expected) => {
    expect(symbols(lines, { options }, offered, settling)).toEqual(expected)
  })
})

describe("a bridge-in to an investing coin", () => {
  const options = [coin(DAI, "DAI"), coin(WETH, "WETH"), coin(NATIVE, "ETH", WETH)]
  const wallet = [coin(DAI, "DAI"), coin(USDC, "USDC", DAI), coin(USDT, "USDT", DAI)]
  const landings = (settling: boolean) =>
    selectInvestCoins([{ asset: asset(WETH) }], { options }, wallet, settling).map((c) => c.coin)

  const BASE_ETH = { symbol: "ETH" }
  const AVALANCHE_WETH_E = { symbol: "ETH", label: "WETH.e", address: AVALANCHE_WETH }

  it.each([
    ["Base's native ETH in Investments, as native ether filled as WETH", BASE_ETH, NATIVE, WETH],
    ["Avalanche's WETH.e in Wallet, as USDC", AVALANCHE_WETH_E, USDC, USDC],
  ])("lands %s", (_, token, address, filled) => {
    const invested = landings(false)
    const routes = bridgeRoutes({ chains: [{ chainId: 10, in: [token] }] }, wallet, { invested })
    expect(routes.map((route) => route.tokens.map((t) => t.symbol))).toEqual([["ETH"]])
    const landing = bridgeLanding(wallet, token, invested)
    expect(landing?.address).toBe(address)
    expect(bridgeOutput(landing!)).toEqual({
      token: address === NATIVE ? "0x0000000000000000000000000000000000000000" : address,
      filled,
    })
  })

  it("asks for any other landing as itself", () => {
    expect(bridgeOutput(coin(USDC, "USDC", DAI))).toEqual({ token: USDC, filled: USDC })
  })

  it.each([
    ["USDC", USDC],
    ["USDT", USDT],
    ["DAI", USDC],
  ])("leaves %s landing in Wallet", (symbol, address) => {
    const origin = { symbol, address: `0x${"0a".repeat(20)}` }
    expect(bridgeLanding(wallet, origin, landings(false))?.address).toBe(address)
  })

  it("lands no ETH while the account owes or claims its name", () => {
    expect(landings(true)).toEqual([])
    expect(bridgeLanding(wallet, BASE_ETH, landings(true))).toBeUndefined()
  })
})

describe("selectInvestDepositFunds", () => {
  const funds = (record: Parameters<typeof selectInvestDepositFunds>[0]) =>
    selectInvestDepositFunds(record, asset(WETH), [NATIVE, WETH])
  const sweep = (portal: string, net: bigint, fee?: bigint) => ({
    portal: portal as `0x${string}`,
    ...(fee === undefined ? {} : { fee: `${fee}` }),
    net: `${net}`,
  })
  const claimed = ({ net, ...rest }: ReturnType<typeof sweep>) =>
    ({ ...rest, netAmount: net } as NonNullable<SipaDeposit["sweeps"]>[number])
  const pending = ({ net, ...rest }: ReturnType<typeof sweep>) =>
    ({ ...rest, amount: net } as NonNullable<SipaDeposit["pendingSweeps"]>[number])

  it.each([
    ["the asset's token", { [WETH.toLowerCase()]: "5" }, 5n],
    [
      "the ether the address wraps, and the token",
      { [NATIVE.toLowerCase()]: "5", [WETH.toLowerCase()]: "2" },
      7n,
    ],
    [
      "another row's coin, more than the asset's",
      { [DAI.toLowerCase()]: "900", [WETH.toLowerCase()]: "5" },
      5n,
    ],
    ["nothing", undefined, 0n],
  ])("an address holding %s", (_name, heldBalances, held) => {
    expect(funds({ heldBalances })).toEqual({ held, swept: 0n, credited: 0n })
  })

  it("counts a sweep the wallet never saw waiting, and what it credits", () => {
    const record = {
      pendingSweeps: [pending(sweep(PORTAL.toUpperCase(), 49n, 1n))],
    }

    expect(funds(record)).toEqual({ held: 0n, swept: 50n, credited: 49n })
  })

  it("adds a top-up to the sweeps before it, and leaves out another portal's sweep", () => {
    const record = {
      heldBalances: { [WETH.toLowerCase()]: "20" },
      sweeps: [claimed(sweep(PORTAL, 49n, 1n)), claimed(sweep(DAI_PORTAL, 700n, 3n))],
      pendingSweeps: [pending(sweep(PORTAL, 9n))],
    }

    expect(funds(record)).toEqual({ held: 20n, swept: 59n, credited: 58n })
  })

  it("has taken in nothing before the rail has a record of the address", () => {
    expect(funds(undefined)).toEqual({ held: 0n, swept: 0n, credited: 0n })
  })
})

describe("investDepositTransition", () => {
  const seen = (held: bigint, swept: bigint) => ({ type: "seen", funds: { held, swept } } as const)

  it("keeps what the address took in once its sweep empties it", () => {
    const funded = investDepositTransition({}, seen(5n, 0n))

    expect(funded).toEqual({ funded: 5n })
    expect(investDepositTransition(funded, seen(0n, 0n))).toBe(funded)
    expect(investDepositTransition(funded, seen(0n, 5n))).toBe(funded)
  })

  it("grows with a top-up, before its sweep or after", () => {
    const funded = investDepositTransition({}, seen(5n, 0n))

    expect(investDepositTransition(funded, seen(9n, 0n))).toEqual({ funded: 9n })
    expect(investDepositTransition(funded, seen(4n, 5n))).toEqual({ funded: 9n })
  })

  it("sees no funds at an address that has taken in none", () => {
    const empty = {}

    expect(investDepositTransition(empty, seen(0n, 0n))).toBe(empty)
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
  const FEE = TERMS.sweepFeeAtomic
  const NONE = { swept: 0n, credited: 0n }

  it.each([
    ["credits the funds less the fee", E18 / 2n, NONE, { arriving: E18 / 2n - FEE }],
    [
      "waits for capacity over what fits now",
      2n * E18,
      NONE,
      { problem: "capacity", arriving: 2n * E18 - FEE },
    ],
    ["credits nothing over the maximum", 4n * E18, NONE, { problem: "limit" }],
    ["promises no credit of funds the fee takes whole", FEE, NONE, {}],
    [
      "credits what a recorded sweep credited, whatever fits now",
      2n * E18,
      { swept: 2n * E18, credited: 2n * E18 - 7n },
      { arriving: 2n * E18 - 7n },
    ],
    [
      "holds a top-up alone to the limits, and adds its credit to the sweep's",
      4n * E18,
      { swept: 3n * E18, credited: 3n * E18 - FEE },
      { arriving: 4n * E18 - 2n * FEE },
    ],
  ])("%s", (_name, funded, funds, outcome) => {
    expect(selectInvestDepositOutcome(funded, funds, TERMS, limits)).toEqual(outcome)
  })

  it("names no problem and no credit while the terms are unread", () => {
    expect(selectInvestDepositOutcome(4n * E18, NONE, undefined, undefined)).toEqual({})
  })
})
