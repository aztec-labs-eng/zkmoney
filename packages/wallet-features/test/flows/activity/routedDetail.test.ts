/** Where a router deep link lands: the sheet of the row it names, once that row is listed. */
import { describe, expect, it } from "vitest"
import type { Feed, FeedItem } from "@obsidion/front-core/headless"
import { routedDetail, type RouterState } from "../../../src/flows/activity/routedDetail"

const tx = { kind: "tx", id: "t1", tx: { txHash: "0xT1" } } as unknown as FeedItem
const link = {
  kind: "link",
  id: "l1",
  link: { txHash: "0xL1", paylink: "https://zk.money/claim#k" },
} as unknown as FeedItem
/** Two transfers in one transaction, the later listed first. */
const later = { kind: "tx", id: "0xt2:1", tx: { txHash: "0xT2" } } as unknown as FeedItem
const first = { kind: "tx", id: "0xT2", tx: { txHash: "0xT2" } } as unknown as FeedItem
const withdrawal = {
  kind: "bridge.withdrawal",
  record: { localId: "w1", l2TxHash: "0xB1" },
} as unknown as Feed["bridge"][number]
const deposit = {
  kind: "bridge.sipaDeposit",
  record: { sipaAddress: "0xd1" },
} as unknown as Feed["bridge"][number]

/** A feed listing these rows; every other part is empty. */
function feed(listed: {
  items?: FeedItem[]
  bridge?: Feed["bridge"]
  runs?: string[]
  requests?: string[]
}): Feed {
  return {
    items: listed.items ?? [],
    bridge: listed.bridge ?? [],
    upgradeRuns: (listed.runs ?? []).map((run) => ({ run })),
    csv: { requests: (listed.requests ?? []).map((id) => ({ id })) },
  } as unknown as Feed
}

const ALL = feed({
  items: [tx, link, later, first],
  bridge: [withdrawal, deposit],
  runs: ["r1"],
  requests: ["q1"],
})
const NOTICE = { notice: "n1", noticeStaleOn: "success" } as const

describe("routedDetail", () => {
  it.each<[string, RouterState, unknown]>([
    ["a tx row by its hash", { openTxHash: "0xT1" }, { kind: "tx", item: tx }],
    [
      "a transaction's first transfer by its hash",
      { openTxHash: "0xT2" },
      { kind: "tx", item: first },
    ],
    [
      "a transaction's later transfer by its row",
      { openTxHash: "0xT2", openTxRow: "0xt2:1" },
      { kind: "tx", item: later },
    ],
    [
      "a creator link by its claim URL",
      { openPaylink: "https://zk.money/claim#k" },
      { kind: "tx", item: link },
    ],
    ["a withdrawal by its id", { openWithdrawalId: "w1" }, { kind: "withdrawal", id: "w1" }],
    ["a withdrawal by its L2 hash", { openTxHash: "0xb1" }, { kind: "withdrawal", id: "w1" }],
    [
      "a deposit by its address",
      { openDepositAddress: "0xD1" },
      { kind: "deposit", address: "0xd1" },
    ],
    ["a listed upgrade run", { openUpgradeRun: "r1" }, { kind: "upgradeRun", id: "r1" }],
    ["a listed request link", { openRequestId: "q1" }, { kind: "requestLink", id: "q1" }],
    ["a bridge-in", { openBridgeIn: "0xO1" }, { kind: "bridgeIn", id: "0xO1" }],
  ])("opens %s", (_, state, detail) => {
    expect(routedDetail(ALL, state)?.detail).toEqual(detail)
  })

  it.each<[string, RouterState]>([
    ["no router state", {}],
    ["a tx row", { openTxHash: "0xT1" }],
    ["a creator link", { openPaylink: "https://zk.money/claim#k" }],
    ["a withdrawal", { openWithdrawalId: "w1" }],
    ["an upgrade run", { openUpgradeRun: "r1" }],
    ["a request link", { openRequestId: "q1" }],
  ])("waits for %s that isn't listed yet", (_, state) => {
    expect(routedDetail(feed({}), state)).toBeUndefined()
  })

  it("waits for a transaction's later transfer while only its first is listed", () => {
    const state = { openTxHash: "0xT2", openTxRow: "0xt2:1" }
    expect(routedDetail(feed({ items: [first] }), state)).toBeUndefined()
  })

  it("opens a bridge-in before its row is listed, and nothing without router state", () => {
    expect(routedDetail(feed({}), { openBridgeIn: "0xO1" })?.detail.kind).toBe("bridgeIn")
    expect(routedDetail(ALL, null)).toBeUndefined()
  })

  it("keeps the notice and when it goes stale, but an upgrade run's notice is its text alone", () => {
    const text = { text: NOTICE.notice, staleOn: "success" }
    expect(routedDetail(ALL, { openTxHash: "0xT1", ...NOTICE })?.notice).toEqual(text)
    expect(routedDetail(ALL, { openWithdrawalId: "w1", ...NOTICE })?.notice).toEqual(text)
    expect(routedDetail(ALL, { openUpgradeRun: "r1", ...NOTICE })?.notice).toEqual({
      text: NOTICE.notice,
    })
  })
})
