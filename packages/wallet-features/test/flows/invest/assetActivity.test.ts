// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { AssetPrice, FeedItem } from "@obsidion/front-core/headless"
import { selectAssetActivity } from "../../../src/flows/invest/assetActivity"
import { arrivalAt } from "../../../src/flows/invest/investAsset"
import { USUAL_ORDER_MS } from "../../../src/flows/invest/investTrade"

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

/** A trade: `in` buys $100 of ETH, `out` sells 0.05 ETH, quoted at 0.029 ETH and $170. */
const order = (id: string, ts: number, direction: "in" | "out", state: object, deposit?: bigint) =>
  ({
    id,
    ts,
    kind: "move",
    trade: true,
    pending: true,
    state,
    move: {
      phase: deposit === undefined ? "burned" : "claimed",
      direction,
      amount: direction === "in" ? 100n * E18 : E18 / 20n,
      quote: { conversionOut: direction === "in" ? 29_100_000_000_000_000n : 170n * E18 },
      ...(deposit === undefined ? {} : { deposit: { amount: deposit } }),
      startTime: ts,
    },
  } as unknown as FeedItem)

/** A running order's remaining time. */
const ETA = { seconds: 900, remaining: true }

const rows = (
  items: FeedItem[],
  over: { now?: number; price?: AssetPrice; eta?: typeof ETA } = {},
) =>
  selectAssetActivity({
    items,
    asset: ETH,
    price: "price" in over ? over.price : PRICE,
    grid: GRID,
    now: over.now ?? SINCE,
    limit: 3,
    orderEta: () => ("eta" in over ? over.eta : ETA),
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

  it("estimates a running buy's ETH from its quote, arriving after its time", () => {
    const [row] = rows([order("buy", SINCE, "in", { kind: "pending" })])
    expect(row).toMatchObject({
      kind: "buy",
      status: "pending",
      arriving: { at: SINCE + ETA.seconds * 1000 },
      sign: "+",
      figure: eth("0.0291"),
      usd: "$100.00",
      estimate: "figure",
    })
  })

  it("estimates what a running sale lands in dollars, its ETH exact", () => {
    const [row] = rows([order("sell", SINCE, "out", { kind: "pending" })])
    expect(row).toMatchObject({
      kind: "sell",
      sign: "\u2212",
      figure: eth("0.05"),
      estimate: "usd",
    })
    expect(row?.usd).toBe("$170.00")
  })

  it("reads a finished order from its deposit, with no estimate", () => {
    const [row] = rows([order("buy", SINCE, "in", { kind: "done" }, 3n * 10n ** 16n)])
    expect(row).toMatchObject({ kind: "buy", status: "done", figure: eth("0.03") })
    expect(row?.arriving).toBeUndefined()
    expect(row?.estimate).toBeUndefined()
  })

  it("lists a sale that hasn't run with what runs, ahead of finished rows, once", () => {
    const dropped = { kind: "delayed", reason: "relayerDropped", dropped: true }
    const list = rows([
      deposit("old", SINCE - 1_000, false),
      order("unrun", SINCE - 50_000, "out", dropped),
      order("running", SINCE - 9_000, "in", { kind: "pending" }),
      order("failed", SINCE - 2_000, "in", { kind: "failed" }),
    ])
    expect(list.map((r) => [r.item.id, r.status])).toEqual([
      ["running", "pending"],
      ["unrun", "unrun"],
      ["old", "done"],
    ])
    expect(list[1]?.arriving).toBeUndefined()
  })

  it("leaves a Savings move out", () => {
    const savings = { ...order("s", SINCE, "in", { kind: "done" }), trade: undefined } as FeedItem
    expect(rows([savings])).toEqual([])
  })

  it("times a running order it can't time by its usual duration, then says only soon", () => {
    const running = order("buy", SINCE, "in", { kind: "pending" })
    expect(rows([running], { eta: undefined })[0]?.arriving).toEqual({
      at: SINCE + USUAL_ORDER_MS,
    })
    expect(rows([running], { eta: undefined, now: SINCE + USUAL_ORDER_MS })[0]?.arriving).toEqual({
      at: undefined,
    })
  })
})
