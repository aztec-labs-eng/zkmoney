// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  selectInvestLine,
  type BalanceEntry,
  type QueryState,
  type RecordSet,
  type SipaDeposit,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import {
  arrivalAhead,
  arrivalAt,
  selectArriving,
  selectAssetPage,
  selectPagedAssets,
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
    phase: "sweeping",
    amountAtomic: String(E18 / 2n),
    tokenAddress: NATIVE,
    rowToken: WETH,
    tokenDecimals: 18,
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
      "arriving late: no time",
      { line: { units: 0n, value: 0n }, arriving, now: SINCE + 86_400_000 },
      { withdraw: "off", arriving: { at: undefined } },
    ],
    [
      "held and more arriving: Withdraw on, the arrival",
      { arriving },
      { figure: { kind: "worth" }, withdraw: "on", arriving: { at: arrivalAt(GRID, SINCE) } },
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

const SCOPE = "sandbox:0xaccount"
const LISTED = { id: "eth", l2Token: "0xe1", decimals: 18 } as SpotAsset
const DELISTED = { id: "btc", l2Token: "0xb2", decimals: 8 } as SpotAsset

const readOf = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const held = (...units: [token: string, atomic: bigint][]) =>
  ({
    records: units.map(([token, atomic]) => ({ scope: SCOPE, token, atomic })),
    loaded: true,
    failed: false,
  } as RecordSet<BalanceEntry>)

/** The assets with a page, for `listed` and the read `assets`, with `units` held. */
const paged = (
  listed: readonly string[] | undefined,
  assets: QueryState<readonly SpotAsset[]>,
  ...units: [token: string, atomic: bigint][]
) => selectPagedAssets(selectInvestLine(listed, assets, readOf([]), held(...units), SCOPE))

describe("selectPagedAssets", () => {
  it("is pending until the assets and the listed ones' units are read", () => {
    expect(paged(["eth"], { status: "pending", refreshing: true })).toEqual({ status: "pending" })
    expect(paged(["eth"], readOf([LISTED]))).toEqual({ status: "pending" })
  })

  it("is the listed assets, then a delisted one the account still holds", () => {
    expect(paged(["eth"], readOf([LISTED, DELISTED]), ["0xe1", 0n], ["0xb2", 1n])).toEqual({
      status: "ready",
      assets: [LISTED, DELISTED],
    })
  })

  it("leaves out a delisted asset the account no longer holds: it has no page", () => {
    expect(paged(["eth"], readOf([LISTED, DELISTED]), ["0xe1", 0n], ["0xb2", 0n])).toEqual({
      status: "ready",
      assets: [LISTED],
    })
  })

  it("is none while Investments is closed", () => {
    expect(paged(undefined, readOf([DELISTED]))).toEqual({ status: "ready", assets: [] })
  })

  it("reports a failed read as failed", () => {
    const failed = { status: "failed", error: new Error("rpc"), refreshing: false } as const
    expect(paged(["eth"], failed)).toEqual({ status: "failed" })
  })
})
