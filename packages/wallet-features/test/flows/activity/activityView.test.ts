// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Feed, FeedItem, MoveItem } from "@obsidion/front-core"
import {
  activeFilters,
  groupByDay,
  isUnclaimedLink,
  NO_FILTERS,
  removeFilter,
  selectActivity,
  selectWalletItems,
  withPaylinks,
  type ActivityFilters,
} from "../../../src/flows/activity/activityView"

const at = (month: number, day: number, hour = 12, minute = 0, ms = 0) =>
  new Date(2026, month - 1, day, hour, minute, 0, ms).getTime()

const NATIVE_ETH = "0x0000000000000000000000000000000000000000"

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
  selectActivity(feed, main, { ...NO_FILTERS, ...filters }, now, []).items.map((i) => i.id)

describe("selectActivity", () => {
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
  const items = [...main, wrapped, unwrapped]

  it("lists what moves the asset, under the Wallet, with its chip", () => {
    const filters = { ...NO_FILTERS, asset: "eth" }
    const list = selectActivity(feed, items, filters, now, [eth])
    expect(list.items.map((i) => i.id)).toEqual(["wrapped", "unwrapped"])
    expect(activeFilters(filters)).toEqual([{ kind: "asset", value: "eth" }])
  })

  it("lists nothing until the assets are read", () => {
    expect(selectActivity(feed, items, { ...NO_FILTERS, asset: "eth" }, now).items).toEqual([])
  })
})

describe("investing activity", () => {
  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
  const L2 = `0x${"e7".repeat(32)}`
  const eth = { id: "eth", held: { underlying: WETH, l2Token: L2 } } as never
  const ethDeposit = item("ethDeposit", at(11, 12, 9), {
    kind: "deposit",
    direction: "in",
    record: { phase: "claimed", tokenAddress: WETH.toLowerCase() },
  })
  const bridging = item("bridging", at(11, 12, 8), {
    kind: "bridgeIn",
    direction: "in",
    pending: true,
    record: { status: "pending", outputToken: WETH },
  })
  const bridgeFilled = item("bridgeFilled", at(11, 12, 7), {
    kind: "bridgeIn",
    direction: "in",
    pending: true,
    record: { status: "filled", outputToken: WETH },
  })
  const bridgedLanded = item("bridgedLanded", at(11, 12, 6), {
    kind: "deposit",
    direction: "in",
    pending: true,
    record: { phase: "sweeping", tokenAddress: NATIVE_ETH, rowToken: WETH },
  })
  const ethWithdrawal = item("ethWithdrawal", at(11, 12, 5), {
    kind: "withdrawal",
    record: { phase: "done", deployment: { l2Token: L2 } },
  })
  const usdcDeposit = item("usdcDeposit", at(11, 12, 4), {
    kind: "deposit",
    direction: "in",
    record: { phase: "claimed", tokenAddress: USDC },
  })
  const bridgePays = item("bridgePays", at(11, 12, 3), {
    kind: "bridgeIn",
    direction: "out",
    record: { status: "filled", outputToken: WETH },
    pays: { name: "leo" },
  })
  const investing = ["ethDeposit", "bridging", "bridgeFilled", "bridgedLanded", "ethWithdrawal"]
  const items = [
    ethDeposit,
    bridging,
    bridgeFilled,
    bridgedLanded,
    ethWithdrawal,
    usdcDeposit,
    bridgePays,
  ]

  it("lists what moves an investing asset on its page, bridge-ins on their way included", () => {
    const list = selectActivity(feed, items, { ...NO_FILTERS, asset: "eth" }, now, [eth])
    expect(list.items.map((i) => i.id)).toEqual(investing)
  })

  it("keeps it off the Wallet filter, which keeps the rest", () => {
    const list = selectActivity(feed, items, { ...NO_FILTERS, account: "wallet" }, now, [eth])
    expect(list.items.map((i) => i.id)).toEqual(["usdcDeposit", "bridgePays"])
  })

  it("keeps it in the unfiltered list", () => {
    const list = selectActivity(feed, items, NO_FILTERS, now, [eth])
    expect(list.items).toEqual(items)
  })

  it("keeps it off the Wallet page", () => {
    expect(selectWalletItems(items, [eth])?.map((i) => i.id)).toEqual(["usdcDeposit", "bridgePays"])
  })

  it("lists nothing on the Wallet page or under its filter until the assets are read", () => {
    expect(selectWalletItems(items, undefined)).toBeUndefined()
    const list = selectActivity(feed, items, { ...NO_FILTERS, account: "wallet" }, now)
    expect(list).toEqual({ account: "main", items: [], unread: true })
  })

  it("lists everything on the Wallet page when there is no investing asset", () => {
    expect(selectWalletItems(items, [])).toEqual(items)
  })

  it("lists the unfiltered list before the assets are read", () => {
    expect(selectActivity(feed, items, NO_FILTERS, now).items).toEqual(items)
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
