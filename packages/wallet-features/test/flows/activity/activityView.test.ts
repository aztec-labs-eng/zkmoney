// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Feed, FeedItem, MoveItem } from "@obsidion/front-core"
import {
  activeFilters,
  groupByDay,
  isUnclaimedLink,
  NO_FILTERS,
  openingFilters,
  removeFilter,
  selectActivity,
  selectWalletPreview,
  withPaylinks,
  type ActivityFilters,
} from "../../../src/flows/activity/activityView"
import { selectInvestingAssets, type InvestingAssets } from "../../../src/flows/invest/investAsset"
import type { SplitEntry } from "../../../src/splits/splitFeed"
import { selectInvestPreview } from "../../../src/flows/invest/assetActivity"

const at = (month: number, day: number, hour = 12, minute = 0, ms = 0) =>
  new Date(2026, month - 1, day, hour, minute, 0, ms).getTime()

// 13 November 2026, 15:00 local.
const now = at(11, 13, 15)

const item = (id: string, ts: number, fields: Record<string, unknown>) =>
  ({ id, ts, direction: "out", pending: false, ...fields } as unknown as FeedItem)

const sent = item("sent", at(11, 13, 11), { kind: "tx", tx: { status: "success" } })
const sending = item("sending", at(11, 13, 10), {
  kind: "tx",
  tx: { status: "pending" },
  pending: true,
})
const received = item("received", at(11, 12), {
  kind: "tx",
  direction: "in",
  tx: { status: "success" },
})
const failedSend = item("failedSend", at(11, 8), { kind: "tx", tx: { status: "failed" } })
const deposit = item("deposit", at(10, 20), {
  kind: "deposit",
  direction: "in",
  record: { phase: "claimed" },
})
const withdrawal = item("withdrawal", at(3, 1), {
  kind: "withdrawal",
  record: { phase: "done" },
})
const move = item("move", at(11, 10), {
  kind: "move",
  move: { holdingId: "usds" },
  state: { kind: "done" },
})
const lastYear = item("lastYear", new Date(2025, 11, 31, 23).getTime(), {
  kind: "tx",
  direction: "in",
  tx: { status: "success" },
})
const request = item("request", at(11, 13, 9), { kind: "request", role: "incoming" })

const main = [sent, sending, request, received, move, failedSend, deposit, withdrawal, lastYear]

const savingsMove = (
  id: string,
  holdingId: string,
  ts: number,
  state = "done",
  intoHoldingId?: string,
) =>
  ({
    id,
    ts,
    kind: "move",
    direction: "in",
    pending: state !== "done",
    move: { holdingId, ...(intoHoldingId ? { intoHoldingId } : {}) },
    state: { kind: state },
  } as unknown as MoveItem)

const usds = savingsMove("usds", "usds", at(11, 10))
const susde = savingsMove("susde", "susde", at(11, 1), "pending")
/** A switch out of sUSDe into USDS: it shows under either vault. */
const toUsds = savingsMove("toUsds", "susde", at(10, 10), "done", "usds")
const feed: Pick<Feed, "savings"> = {
  savings: { items: [usds, susde, toUsds], hydrated: true },
}

const ids = (filters: Partial<ActivityFilters>) =>
  selectActivity(feed, main, { ...NO_FILTERS, ...filters }, now).items.map((i) => i.id)

describe("selectActivity", () => {
  it("lists a paid split with the completed, but not where its payments or an asset file", () => {
    const split = { kind: "split", id: "split_0", ts: at(11, 13), pending: false } as SplitEntry
    const shown = (filters: Partial<ActivityFilters>) =>
      selectActivity(feed, [split], { ...NO_FILTERS, ...filters }, now).items.length === 1
    expect(shown({})).toBe(true)
    expect(shown({ account: "wallet", statuses: ["completed"] })).toBe(true)
    expect(shown({ types: ["received"] })).toBe(false)
    expect(shown({ account: "investments" })).toBe(false)
    expect(shown({ asset: "eth" })).toBe(false)
    expect(shown({ paylinks: true })).toBe(false)
  })

  it("lists Main's feed without unpaid requests when nothing is filtered", () => {
    expect(ids({})).toEqual([
      "sent",
      "sending",
      "received",
      "move",
      "failedSend",
      "deposit",
      "withdrawal",
      "lastYear",
    ])
  })

  it.each<[string, Partial<ActivityFilters>, string[]]>([
    ["Wallet", { account: "wallet" }, ids({})],
    ["Savings", { account: "savings" }, ["usds", "susde", "toUsds"]],
    ["a vault", { account: "savings", vault: "usds" }, ["usds", "toUsds"]],
    ["the vault a switch left", { account: "savings", vault: "susde" }, ["susde", "toUsds"]],
    ["a vault without Savings", { vault: "usds" }, ids({})],
    ["Sent", { types: ["sent"] }, ["sent", "sending", "failedSend"]],
    ["Received", { types: ["received"] }, ["received", "lastYear"]],
    ["Deposits", { types: ["deposits"] }, ["deposit"]],
    ["Withdrawals", { types: ["withdrawals"] }, ["withdrawal"]],
    ["Moves", { types: ["moves"] }, ["move"]],
    [
      "Completed",
      { statuses: ["completed"] },
      ["sent", "received", "move", "deposit", "withdrawal", "lastYear"],
    ],
    ["In progress", { statuses: ["inProgress"] }, ["sending"]],
    ["Failed", { statuses: ["failed"] }, ["failedSend"]],
    [
      "Last 7 days",
      { date: { period: "last7" } },
      ["sent", "sending", "received", "move", "failedSend"],
    ],
    [
      "Last 30 days",
      { date: { period: "last30" } },
      ["sent", "sending", "received", "move", "failedSend", "deposit"],
    ],
    [
      "This year",
      { date: { period: "thisYear" } },
      ["sent", "sending", "received", "move", "failedSend", "deposit", "withdrawal"],
    ],
  ])("filters by %s alone", (_, filters, expected) => {
    expect(ids(filters)).toEqual(expected)
  })

  it("combines filters across groups and ORs within one", () => {
    expect(
      ids({ types: ["sent", "received"], statuses: ["completed"], date: { period: "last7" } }),
    ).toEqual(["sent", "received"])
    expect(
      ids({ account: "savings", statuses: ["inProgress"], date: { period: "last30" } }),
    ).toEqual(["susde"])
  })

  it("keeps a custom range's first and last days whole", () => {
    const edge = (id: string, ts: number) => item(id, ts, { kind: "tx", tx: { status: "success" } })
    const items = [
      edge("afterTo", at(11, 11, 0, 0)),
      edge("toEnd", at(11, 10, 23, 59, 999) + 59_000),
      edge("fromStart", at(11, 1, 0, 0)),
      edge("beforeFrom", at(11, 1, 0, 0) - 1),
    ]
    const list = selectActivity(
      feed,
      items,
      { ...NO_FILTERS, date: { from: "2026-11-01", to: "2026-11-10" } },
      now,
    )
    expect(list.items.map((i) => i.id)).toEqual(["toEnd", "fromStart"])
  })

  it("keeps a one-day range's whole day", () => {
    expect(ids({ date: { from: "2026-11-13", to: "2026-11-13" } })).toEqual(["sent", "sending"])
  })

  it("returns nothing when no item matches", () => {
    expect(ids({ types: ["withdrawals"], statuses: ["failed"] })).toEqual([])
    expect(ids({ account: "savings", vault: "morpho" })).toEqual([])
  })
})

describe("activeFilters", () => {
  const filters: ActivityFilters = {
    account: "savings",
    vault: "usds",
    types: ["moves"],
    statuses: ["failed"],
    date: { period: "last30" },
  }

  it("lists each applied filter once, in the panel's order", () => {
    expect(activeFilters(filters).map((f) => f.kind)).toEqual([
      "account",
      "vault",
      "type",
      "status",
      "date",
    ])
    expect(activeFilters(NO_FILTERS)).toEqual([])
  })

  it("drops the vault with Savings", () => {
    const [account] = activeFilters(filters)
    expect(removeFilter(filters, account)).toMatchObject({ account: undefined, vault: undefined })
  })

  it.each(activeFilters(filters).slice(1))("removes $kind alone", (active) => {
    const left = activeFilters(removeFilter(filters, active))
    expect(left).toHaveLength(4)
    expect(left).not.toContainEqual(active)
  })
})

describe("the Paylinks filter", () => {
  const link = (id: string, paylinkStatus: string, funding = "settled") =>
    item(id, at(11, 13, 8), { kind: "link", paylinkStatus, funding })
  const unclaimed = link("unclaimed", "awaitingClaim")
  const claimed = link("claimed", "claimed")
  const expired = link("expired", "expired")
  const unfunded = link("unfunded", "awaitingClaim", "failed")
  const links = [sent, unclaimed, claimed, expired, unfunded, deposit]

  it("counts only the links sent and funded that nobody has claimed", () => {
    expect(links.filter(isUnclaimedLink).map((i) => i.id)).toEqual(["unclaimed"])
  })

  it("lists only those links, under the Wallet, with its chip and the other filters kept", () => {
    const filters = withPaylinks({
      ...NO_FILTERS,
      account: "savings",
      vault: "usds",
      date: { period: "last7" },
    })
    expect(selectActivity(feed, links, filters, now).items.map((i) => i.id)).toEqual(["unclaimed"])
    expect(activeFilters(filters).map((f) => f.kind)).toEqual(["paylinks", "date"])
    const [chip] = activeFilters(filters)
    expect(
      selectActivity(feed, links, removeFilter(filters, chip), now).items.map((i) => i.id),
    ).toEqual(["sent", "claimed", "unfunded"])
  })

  it("keeps the links that still hold their funds out of the unfiltered list", () => {
    const ids = selectActivity(feed, links, NO_FILTERS, now).items.map((i) => i.id)
    expect(ids).not.toContain("unclaimed")
    expect(ids).not.toContain("expired")
  })
})

describe("the asset filter", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  const L2 = `0x${"e7".repeat(32)}`
  const eth = { id: "eth", held: { underlying: WETH, l2Token: L2 } } as never
  const wrapped = item("wrapped", at(11, 9), {
    kind: "deposit",
    direction: "in",
    pending: true,
    record: {
      phase: "sweeping",
      tokenAddress: "0x0000000000000000000000000000000000000000",
      rowToken: WETH,
    },
  })
  const unwrapped = item("unwrapped", at(11, 8), {
    kind: "withdrawal",
    record: { phase: "done", deployment: { l2Token: L2.toUpperCase().replace("0X", "0x") } },
  })
  const bridging = item("bridging", at(11, 8, 9), {
    kind: "bridgeIn",
    direction: "in",
    pending: true,
    record: { status: "pending", outputToken: WETH },
  })
  const paying = item("paying", at(11, 8, 8), {
    kind: "bridgeIn",
    record: { status: "filled", outputToken: WETH },
    pays: { payee: "leo" },
  })
  const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
  const btc = { id: "btc", held: { underlying: WBTC, l2Token: `0x${"b7".repeat(32)}` } } as never
  const bought = item("bought", at(11, 7), {
    kind: "deposit",
    direction: "in",
    record: { phase: "claimed", tokenAddress: WBTC },
  })
  const items = [...main, wrapped, unwrapped, bought]

  const read = { status: "ready", assets: [eth, btc] } as const
  const listed = (filters: Partial<ActivityFilters>, assets: InvestingAssets = read) =>
    selectActivity(feed, items, { ...NO_FILTERS, ...filters }, now, assets)

  it("lists what moves the asset, under the Wallet, with its chip", () => {
    const filters = { ...NO_FILTERS, asset: "eth" }
    const bridged = [...main, wrapped, bridging, paying, unwrapped, bought]
    expect(selectActivity(feed, bridged, filters, now, read).items.map((i) => i.id)).toEqual([
      "wrapped",
      "bridging",
      "unwrapped",
    ])
    expect(activeFilters(filters)).toEqual([{ kind: "asset", value: "eth" }])
  })

  it("lists only the named asset's activity when several have a page", () => {
    expect(listed({ asset: "btc" }).items.map((i) => i.id)).toEqual(["bought"])
  })

  it("leaves what moves any asset to its page, off the Wallet filter", () => {
    expect(listed({ account: "wallet" }).items.map((i) => i.id)).toEqual(ids({ account: "wallet" }))
  })

  it("keeps it in the unfiltered list, read or not", () => {
    const all = [...ids({}), "wrapped", "unwrapped", "bought"]
    expect(listed({}).items.map((i) => i.id)).toEqual(all)
    expect(listed({}, { status: "pending" }).items.map((i) => i.id)).toEqual(all)
  })

  it.each([
    ["the asset", { asset: "eth" }],
    ["the Wallet", { account: "wallet" as const }],
    ["the Investments", { account: "investments" as const }],
  ])("lists nothing under %s filter while the assets are unread or failed", (_, filters) => {
    for (const status of ["pending", "failed"] as const)
      expect(listed(filters, { status })).toEqual({ account: "main", items: [], assets: status })
  })

  describe("the Investments filter", () => {
    const only = { status: "ready", assets: [eth] } as const
    const idsOf = (filters: Partial<ActivityFilters>, assets: InvestingAssets) =>
      listed(filters, assets).items.map((i) => i.id)

    it.each([
      ["one asset", only, ["wrapped", "unwrapped"]],
      ["several assets", read, ["wrapped", "unwrapped", "bought"]],
    ] as const)("lists what moves any investing asset, with %s", (_, assets, expected) => {
      expect(idsOf({ account: "investments" }, assets)).toEqual(expected)
    })

    it.each([
      ["one asset", only],
      ["several assets", read],
    ] as const)("and the Wallet filter split the whole list between them, with %s", (_, assets) => {
      const wallet = idsOf({ account: "wallet" }, assets)
      const investments = idsOf({ account: "investments" }, assets)
      expect(wallet.filter((id) => investments.includes(id))).toEqual([])
      expect([...wallet, ...investments].sort()).toEqual(idsOf({}, assets).sort())
    })

    it("lists the same rows as the Investments preview", () => {
      const amounted = items.map((item) =>
        "record" in item
          ? ({
              ...item,
              record: { ...item.record, amountAtomic: "1", rawAmount: "1", tokenDecimals: 18 },
            } as unknown as FeedItem)
          : item,
      )
      const preview = selectInvestPreview({
        feed: { items: amounted, hydrated: true },
        assets: {
          status: "ready",
          value: [
            Object.assign({ decimals: 18 }, eth),
            Object.assign({ decimals: 8 }, btc),
          ] as never,
          refreshing: false,
        },
        prices: { status: "pending", refreshing: true },
        symbolOf: (id) => id,
        grid: undefined,
        now,
        limit: 3,
      })
      expect(preview?.map((r) => r.item.id).sort()).toEqual(
        idsOf({ account: "investments" }, read).sort(),
      )
    })
  })

  describe("the Wallet preview", () => {
    const home = { items, hydrated: true }
    const settled = main.filter((i) => i !== request)

    it("lists Main's settled items but what moves an investing asset", () => {
      expect(selectWalletPreview(home, read)).toEqual(settled)
    })

    it("leaves a bridge-in of an investing asset's token off, on its way or landed", () => {
      const landed = { ...bridging, id: "landed", pending: false } as FeedItem
      const filled = {
        ...landed,
        record: { status: "filled", outputToken: WETH },
      } as unknown as FeedItem
      const preview = selectWalletPreview(
        { items: [...items, bridging, filled], hydrated: true },
        read,
      )
      expect(preview).toEqual(settled)
    })

    it("keeps a delisted asset's activity under Investments, held or not", () => {
      const manifest = selectInvestingAssets({
        status: "ready",
        value: [eth, btc],
        refreshing: false,
      })
      expect(selectWalletPreview(home, manifest)).toEqual(settled)
      expect(listed({ asset: "btc" }, manifest).items.map((i) => i.id)).toEqual(["bought"])
    })

    it.each(["pending", "failed"] as const)(
      "is unread while the assets' read is %s, so no investing row shows and then leaves",
      (status) => {
        expect(selectWalletPreview(home, { status })).toBeUndefined()
      },
    )

    it("agrees with the Wallet filter its View all opens: the same items once read, both waiting until then", () => {
      const filter = (assets: InvestingAssets) =>
        selectActivity(
          feed,
          items,
          openingFilters(new URLSearchParams("account=wallet")),
          now,
          assets,
        )
      expect(filter(read).items).toEqual(selectWalletPreview(home, read))
      for (const status of ["pending", "failed"] as const) {
        expect(selectWalletPreview(home, { status })).toBeUndefined()
        expect(filter({ status })).toMatchObject({ items: [], assets: status })
      }
    })

    it("is unread while the feed is", () => {
      expect(selectWalletPreview({ ...home, hydrated: false }, read)).toBeUndefined()
    })
  })
})

describe("groupByDay", () => {
  it("puts items under the local day each falls on", () => {
    const groups = groupByDay([sent, sending, received, lastYear])
    expect(groups.map((g) => [g.day, g.items.map((i) => i.id)])).toEqual([
      ["2026-11-13", ["sent", "sending"]],
      ["2026-11-12", ["received"]],
      ["2025-12-31", ["lastYear"]],
    ])
  })
})

describe("openingFilters", () => {
  it.each([
    ["account=wallet", { ...NO_FILTERS, account: "wallet" }],
    ["account=savings", { ...NO_FILTERS, account: "savings" }],
    ["account=investments", { ...NO_FILTERS, account: "investments" }],
    ["asset=eth", { ...NO_FILTERS, asset: "eth" }],
    ["account=other", NO_FILTERS],
    ["", NO_FILTERS],
  ])("opens ?%s on its filter", (query, filters) => {
    expect(openingFilters(new URLSearchParams(query))).toEqual(filters)
  })
})
