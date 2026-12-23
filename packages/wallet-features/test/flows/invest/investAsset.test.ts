// @vitest-environment node
import { describe, expect, it } from "vitest"
import type {
  BridgeInRecord,
  FeedItem,
  QueryState,
  SipaDeposit,
  SpotAsset,
} from "@obsidion/front-core/headless"
import {
  arrivalAhead,
  arrivalAt,
  movesAsset,
  selectArriving,
  selectAssetPage,
  selectInvestingAssets,
} from "../../../src/flows/invest/investAsset"

const E18 = 10n ** 18n
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
const ETH = { held: { underlying: WETH.toLowerCase() }, decimals: 18 } as never
const GRID = { l1GenesisTime: 0, slotDuration: 1 }
const SINCE = 1_797_000_000_000

const deposit = (over: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: "0x00000000000000000000000000000000000000bb",
    phase: "sweeping",
    amountAtomic: String(E18 / 2n),
    tokenAddress: NATIVE,
    rowToken: WETH,
    tokenDecimals: 18,
    fee: "0",
    startTime: SINCE,
    ...over,
  } as SipaDeposit)

describe("selectArriving", () => {
  it.each([
    ["a deposit in the asset's decimals", [deposit()], { units: E18 / 2n, since: SINCE }],
    [
      "a token with fewer decimals, scaled up",
      [deposit({ amountAtomic: "5", tokenDecimals: 1 })],
      { units: E18 / 2n, since: SINCE },
    ],
    [
      "a token with more decimals, floored",
      [deposit({ amountAtomic: String(E18 * 10n + 9n), tokenDecimals: 19 })],
      { units: E18, since: SINCE },
    ],
    [
      "several, from the earliest",
      [deposit({ startTime: SINCE + 5 }), deposit({ startTime: SINCE - 5 })],
      { units: E18, since: SINCE - 5 },
    ],
    ["nothing once a deposit settles", [deposit({ phase: "claimed" })], undefined],
    [
      "nothing for an ETH deposit waiting on recovery",
      [deposit({ phase: "recoverable" })],
      undefined,
    ],
    [
      "nothing for a WETH deposit waiting on recovery",
      [deposit({ phase: "recoverable", tokenAddress: WETH })],
      undefined,
    ],
    [
      "nothing for an address that names a token but was never funded",
      [deposit({ phase: "broadcast", amountAtomic: "0" })],
      undefined,
    ],
    ["nothing for a deposit of another token", [deposit({ rowToken: DAI })], undefined],
  ])("sums %s", (_, records, expected) => {
    expect(selectArriving(records, ETH)).toEqual(expected)
  })

  const SIPA = "0x00000000000000000000000000000000000000aa"
  const bridging = (over: Partial<BridgeInRecord> = {}): BridgeInRecord =>
    ({
      status: "pending",
      recipient: SIPA,
      outputToken: WETH,
      outputSymbol: "WETH",
      outputAmount: String(E18 / 4n),
      outputDecimals: 18,
      sweepFee: "0",
      startTime: SINCE - 5,
      ...over,
    } as BridgeInRecord)
  const unfunded = deposit({ sipaAddress: SIPA, phase: "broadcast", amountAtomic: "0" })

  it.each([
    [
      "a bridge-in of WETH still crossing to an unfunded address, untimed",
      [unfunded],
      [bridging()],
      { units: E18 / 4n, since: undefined },
    ],
    [
      "a funded address once, not again for its bridge-in",
      [deposit({ sipaAddress: SIPA })],
      [bridging()],
      { units: E18 / 2n, since: SINCE },
    ],
    [
      "a bridge-in that filled to an address not yet funded, untimed",
      [unfunded],
      [bridging({ status: "filled" })],
      { units: E18 / 4n, since: undefined },
    ],
    [
      "a funded deposit and a bridge-in still crossing, untimed together",
      [deposit(), unfunded],
      [bridging()],
      { units: (E18 * 3n) / 4n, since: undefined },
    ],
    [
      "nothing for a bridge-in whose address was funded and settled",
      [deposit({ sipaAddress: SIPA, phase: "claimed" })],
      [bridging({ status: "filled" })],
      undefined,
    ],
    [
      "nothing for a bridge-in that was refunded",
      [unfunded],
      [bridging({ status: "refunded" })],
      undefined,
    ],
    [
      "nothing for a bridge-in of a dollar coin",
      [unfunded],
      [bridging({ outputToken: DAI })],
      undefined,
    ],
    [
      "nothing for a bridge-in that pays someone else",
      [unfunded],
      [bridging({ pays: { payee: "ada" } as never })],
      undefined,
    ],
  ])("sums %s", (_, records, bridgeIns, expected) => {
    expect(selectArriving(records, ETH, bridgeIns)).toEqual(expected)
  })

  it("sums each at its net off its stored or quoted fee, and leaves out one with no fee yet", () => {
    const FEE = 27n * 10n ** 13n
    const quoted = bridging({ sweepFee: String(FEE) })
    expect(selectArriving([deposit({ fee: String(FEE) }), unfunded], ETH, [quoted])).toEqual({
      units: (E18 * 3n) / 4n - 2n * FEE,
      since: undefined,
    })
    expect(selectArriving([deposit({ fee: undefined })], ETH, [])).toBeUndefined()
    expect(selectArriving([unfunded], ETH, [bridging({ sweepFee: undefined })])).toBeUndefined()
    expect(selectArriving([deposit({ fee: undefined }), unfunded], ETH, [quoted])).toEqual({
      units: E18 / 4n - FEE,
      since: undefined,
    })
  })
})

describe("movesAsset", () => {
  const bridgeIn = (outputToken: string | undefined, pays?: object) =>
    ({ kind: "bridgeIn", record: { outputToken }, ...(pays && { pays }) } as unknown as FeedItem)

  it.each([
    ["a bridge-in that lands its WETH", bridgeIn(WETH), true],
    ["a bridge-in that lands a dollar coin", bridgeIn(DAI), false],
    ["a bridge-in kept before its token was", bridgeIn(undefined), false],
    ["a bridge-in that pays someone else", bridgeIn(WETH, { payee: "ada" }), false],
    ["a deposit of ether, which settles in WETH", { kind: "deposit", record: deposit() }, true],
  ])("moves Ether for %s: %s", (_, item, moves) => {
    expect(movesAsset(item as FeedItem, ETH)).toBe(moves)
  })
})

describe("arrivalAhead", () => {
  const at = arrivalAt(GRID, SINCE)

  it.each([
    ["the time while it is ahead", GRID, at - 1, at],
    ["nothing once it has passed", GRID, at, undefined],
    ["nothing while the grid is unread", undefined, SINCE, undefined],
  ])("gives %s", (_, grid, now, expected) => {
    expect(arrivalAhead(grid, SINCE, now)).toBe(expected)
  })
})

describe("selectAssetPage", () => {
  const ready = (value: number): QueryState<number> => ({ status: "ready", value } as never)
  const arriving = { units: E18 / 2n, since: SINCE }
  const page = (over: Partial<Parameters<typeof selectAssetPage>[0]> = {}) =>
    selectAssetPage({
      line: { units: E18 / 2n, value: 1_712n * E18 },
      hidden: false,
      sync: { syncing: false, readThisSession: true },
      arriving: undefined,
      change: ready(121),
      grid: GRID,
      now: SINCE,
      ...over,
    })

  it.each([
    [
      "held: its worth, units and move, Withdraw on",
      {},
      { figure: { kind: "worth" }, units: E18 / 2n, withdraw: "on", move: { direction: "up" } },
    ],
    [
      "hidden: no move",
      { hidden: true },
      { figure: { kind: "hidden" }, units: E18 / 2n, withdraw: "on", move: undefined },
    ],
    [
      "none held and some arriving: the units on the way, Withdraw off, the arrival",
      { line: { units: 0n, value: 0n }, arriving },
      {
        figure: { kind: "arriving", units: E18 / 2n },
        units: undefined,
        withdraw: "off",
        arriving: { at: arrivalAt(GRID, SINCE) },
      },
    ],
    [
      "arriving by a bridge-in still crossing: no time",
      { line: { units: 0n, value: 0n }, arriving: { units: E18 / 2n, since: undefined } },
      { figure: { kind: "arriving", units: E18 / 2n }, arriving: { at: undefined } },
    ],
    [
      "arriving late: no time",
      { line: { units: 0n, value: 0n }, arriving, now: SINCE + 86_400_000 },
      { withdraw: "off", arriving: { at: undefined } },
    ],
    [
      "held and more arriving: Withdraw on, what arrives beside it",
      { arriving },
      {
        figure: { kind: "worth" },
        withdraw: "on",
        arriving: { at: arrivalAt(GRID, SINCE), more: arriving.units },
      },
    ],
    [
      "none held, none arriving: no Withdraw",
      { line: { units: 0n, value: 0n } },
      { withdraw: "none" },
    ],
    ["unread", { line: {} }, { figure: undefined, units: undefined, withdraw: "none" }],
  ])("%s", (_, over, expected) => {
    expect(page(over)).toMatchObject(expected)
  })
})

const LISTED = { id: "eth", held: { underlying: "0xe1", l2Token: "0xe2" } } as SpotAsset
const DELISTED = { id: "btc", held: { underlying: "0xb1", l2Token: "0xb2" } } as SpotAsset

describe("selectInvestingAssets", () => {
  it("is every asset the manifest names, with no balance, listing or Ethereum read", () => {
    const holdings: QueryState<readonly SpotAsset[]> = {
      status: "ready",
      value: [LISTED, DELISTED],
      refreshing: false,
    }
    expect(selectInvestingAssets(holdings)).toEqual({ status: "ready", assets: [LISTED, DELISTED] })
  })

  it("keeps the last read through a failed re-read", () => {
    const kept = {
      status: "ready",
      value: [LISTED],
      refreshing: false,
      error: new Error("rpc"),
    } as const
    expect(selectInvestingAssets(kept)).toEqual({ status: "ready", assets: [LISTED] })
  })

  it.each([
    [{ status: "pending", refreshing: true }, "pending"],
    [{ status: "failed", error: new Error("rpc"), refreshing: false }, "pending"],
    [{ status: "failed", error: new Error("rpc"), refreshing: true }, "pending"],
    [{ status: "failed", error: new Error("rpc"), refreshing: false, gaveUp: true }, "failed"],
  ] as const)("reports %o as %s", (holdings, status) => {
    expect(selectInvestingAssets(holdings)).toEqual({ status })
  })
})
