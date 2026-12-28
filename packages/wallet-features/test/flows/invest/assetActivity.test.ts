// @vitest-environment node
import { describe, expect, it } from "vitest"
import type {
  AssetPrice,
  FeedItem,
  QueryState,
  SpotAsset,
  SpotPriceRead,
} from "@obsidion/front-core/headless"
import { selectAssetActivity, selectInvestPreview } from "../../../src/flows/invest/assetActivity"
import { arrivalAt } from "../../../src/flows/invest/investAsset"

const E18 = 10n ** 18n
const GRID = { l1GenesisTime: 0, slotDuration: 1 }
const SINCE = 1_797_000_000_000
const ETH = { decimals: 18, symbol: "ETH" }
/** `0.50` in ether, as a row shows it. */
const eth = (figure: string) => [figure, "ETH"].join(" ")
/** $3,424.80 at 8 decimals. */
const PRICE: AssetPrice = { usd: 342_480_000_000n, at: 0 }

const deposit = (id: string, ts: number, pending: boolean, phase = "claimed", atomic = E18 / 2n) =>
  ({
    id,
    ts,
    kind: "deposit",
    direction: "in",
    pending,
    record: { phase, amountAtomic: String(atomic), tokenDecimals: 18, startTime: ts },
  } as unknown as FeedItem)

const withdrawal = (id: string, ts: number, phase = "done", raw: string | undefined = "3") =>
  ({
    id,
    ts,
    kind: "withdrawal",
    direction: "out",
    pending: phase !== "done" && phase !== "failed",
    record: {
      phase,
      rawAmount: raw && String((BigInt(raw) * E18) / 10n),
      amount: "0.3",
      tokenDecimals: 18,
      startTime: ts,
    },
  } as unknown as FeedItem)

/** A bridge-in from Base landing 0.0998 ETH as WETH, as the feed lists it until its deposit is funded. */
const bridgeIn = (id: string, ts: number, status: string) =>
  ({
    id,
    ts,
    kind: "bridgeIn",
    direction: "in",
    pending: status === "pending" || status === "filled",
    record: {
      status,
      outputSymbol: "WETH",
      outputAmount: String((E18 * 998n) / 10_000n),
      outputDecimals: 18,
      sweepFee: "0",
      startTime: ts,
    },
  } as unknown as FeedItem)

const rows = (items: FeedItem[], over: { now?: number; price?: AssetPrice } = {}) =>
  selectAssetActivity({
    items,
    asset: ETH,
    price: "price" in over ? over.price : PRICE,
    grid: GRID,
    now: over.now ?? SINCE,
    limit: 3,
  })

describe("selectAssetActivity", () => {
  it("lists a deposit on its way first, with when it arrives, then the newest", () => {
    const list = rows([
      withdrawal("out", SINCE - 1_000),
      deposit("old", SINCE - 9_000, false),
      deposit("coming", SINCE - 20_000, true, "sweeping"),
      deposit("older", SINCE - 30_000, false),
    ])
    expect(list.map((r) => r.item.id)).toEqual(["coming", "out", "old"])
    expect(list[0]).toMatchObject({
      kind: "deposit",
      status: "pending",
      arriving: { at: arrivalAt(GRID, SINCE - 20_000) },
      sign: "+",
      figure: eth("0.50"),
      usd: "$1,712.40",
    })
  })

  it.each([
    [
      "a finished deposit",
      deposit("d", SINCE, false),
      { kind: "deposit", status: "done", sign: "+", figure: eth("0.50") },
    ],
    [
      "a withdrawal, with U+2212",
      withdrawal("w", SINCE),
      { kind: "withdraw", status: "done", sign: "\u2212", figure: eth("0.30"), usd: "$1,027.44" },
    ],
    [
      "a withdrawal read from its display amount",
      withdrawal("w", SINCE, "done", undefined),
      { figure: eth("0.30") },
    ],
    ["a failed withdrawal", withdrawal("w", SINCE, "failed"), { status: "failed" }],
    ["a failed deposit", deposit("d", SINCE, false, "failed"), { status: "failed" }],
    [
      "a bridge-in refunded to its chain as failed",
      bridgeIn("b", SINCE, "refunded"),
      { kind: "deposit", status: "failed", figure: eth("0.0998") },
    ],
    [
      "a deposit waiting on recovery as failed",
      deposit("d", SINCE, true, "recoverable"),
      { kind: "deposit", status: "failed" },
    ],
    [
      "a deposit sent back to Ethereum as recovered, unsigned",
      deposit("d", SINCE, false, "recovered"),
      { kind: "deposit", status: "recovered", sign: "" },
    ],
  ])("reads %s", (_, item, expected) => {
    const [row] = rows([item])
    expect(row).toMatchObject(expected)
    expect(row?.arriving).toBeUndefined()
  })

  it("lists a bridge-in on its way as a deposit arriving, with no time", () => {
    const [row] = rows([bridgeIn("b", SINCE, "pending")])
    expect(row).toMatchObject({
      kind: "deposit",
      status: "pending",
      arriving: { at: undefined },
      sign: "+",
      figure: eth("0.0998"),
    })
  })

  it("counts a bridge-in on its way at its net off its quoted fee, and shows its gross unsigned where none is", () => {
    const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
    const ether = (sweepFee?: string) => {
      const item = bridgeIn("b", SINCE, "filled") as unknown as { record: object }
      return {
        ...item,
        record: {
          ...item.record,
          outputToken: WETH,
          outputSymbol: "WETH",
          sweepFee,
        },
      } as unknown as FeedItem
    }
    const of = (item: FeedItem) =>
      selectAssetActivity({
        items: [item],
        asset: ETH,
        price: PRICE,
        grid: GRID,
        now: SINCE,
        limit: 3,
      })
    expect(of(ether(String(27n * 10n ** 13n)))[0]).toMatchObject({ figure: eth("0.0995") })
    const [unpriced] = of(ether(undefined))
    expect(unpriced).toMatchObject({
      figure: eth("0.0998"),
      sign: "",
      usd: undefined,
      unpriced: true,
    })
    expect(unpriced?.arriving).toBeUndefined()
  })

  it("shows a deposit too small for its places as less than the smallest, never as none", () => {
    expect(rows([deposit("d", SINCE, false, "claimed", 10n)])[0]?.figure).toBe(eth("<0.0001"))
  })

  it("says only that a late deposit is coming", () => {
    const [row] = rows([deposit("d", SINCE, true, "sweeping")], { now: SINCE + 86_400_000 })
    expect(row?.arriving).toEqual({ at: undefined })
  })

  it("names no worth while the price is unread, and skips other kinds", () => {
    const other = { id: "tx", ts: SINCE, kind: "tx" } as unknown as FeedItem
    const list = rows([deposit("d", SINCE, false), other], { price: undefined })
    expect(list).toHaveLength(1)
    expect(list[0]?.usd).toBeUndefined()
  })
})

describe("selectInvestPreview", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
  const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
  const ether = { id: "eth", decimals: 18, held: { underlying: WETH, l2Token: "0xe7" } }
  const bitcoin = { id: "btc", decimals: 8, held: { underlying: WBTC, l2Token: "0xb7" } }
  const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
  const assets = ready([ether, bitcoin] as unknown as SpotAsset[])
  const prices = ready([{ ...PRICE, asset: ether }] as unknown as SpotPriceRead[])
  const landed = (id: string, ts: number, tokenAddress: string, atomic: bigint) =>
    ({
      id,
      ts,
      kind: "deposit",
      direction: "in",
      pending: false,
      record: {
        phase: "claimed",
        amountAtomic: String(atomic),
        tokenAddress,
        tokenDecimals: 18,
        startTime: ts,
      },
    } as unknown as FeedItem)
  const leaving = (id: string, ts: number, l2Token: string) =>
    ({
      id,
      ts,
      kind: "withdrawal",
      direction: "out",
      pending: true,
      record: {
        phase: "submitted",
        rawAmount: "1000000",
        amount: "0.01",
        tokenDecimals: 8,
        startTime: ts,
        deployment: { l2Token },
      },
    } as unknown as FeedItem)
  const items = [
    landed("dollars", SINCE, USDC, 250n * E18),
    landed("ether", SINCE - 1_000, WETH, E18 / 2n),
    leaving("bitcoin", SINCE - 9_000, "0xb7"),
    landed("older", SINCE - 20_000, WETH, E18 / 10n),
    landed("oldest", SINCE - 30_000, WETH, E18 / 10n),
  ]
  const preview = (
    over: {
      feed?: object
      assets?: QueryState<readonly SpotAsset[]>
      prices?: QueryState<readonly SpotPriceRead[]>
    } = {},
  ) =>
    selectInvestPreview({
      feed: { items, hydrated: true, ...over.feed },
      assets: over.assets ?? assets,
      prices: over.prices ?? prices,
      symbolOf: (id) => id.toUpperCase(),
      grid: GRID,
      now: SINCE,
      limit: 3,
    })

  it("lists what moves each investing asset, a delisted one with no line included, running first, then the newest, capped", () => {
    const rows = preview()
    expect(rows?.map((r) => r.item.id)).toEqual(["bitcoin", "ether", "older"])
    expect(rows?.[0]).toMatchObject({ kind: "withdraw", status: "pending" })
    expect(rows?.[1]).toMatchObject({ figure: eth("0.50"), usd: "$1,712.40" })
  })

  it("is unread while the feed or the assets are", () => {
    expect(preview({ feed: { hydrated: false } })).toBeUndefined()
    expect(preview({ assets: { status: "pending", refreshing: true } })).toBeUndefined()
  })

  it("shows both assets' rows in one step, never one asset before the other", () => {
    const steps = [
      preview({ assets: { status: "pending", refreshing: true } }),
      preview({ prices: { status: "pending", refreshing: true } }),
      preview(),
    ].map((rows) => rows?.map((r) => r.item.id))
    expect(steps).toEqual([undefined, ["bitcoin", "ether", "older"], ["bitcoin", "ether", "older"]])
  })

  it("fills in the dollar worth once the prices are read, with the same rows", () => {
    const unpriced = preview({ prices: { status: "pending", refreshing: true } })
    expect(unpriced?.map((r) => r.usd)).toEqual([undefined, undefined, undefined])
    expect(preview()?.[1]?.usd).toBe("$1,712.40")
  })

  it.each([
    [
      "once the assets' read failed",
      { assets: { status: "failed", error: new Error("rpc"), refreshing: false } as const },
    ],
    ["with no investing activity", { feed: { items: [items[0]] } }],
  ])("is empty %s", (_, over) => {
    expect(preview(over)).toEqual([])
  })
})
