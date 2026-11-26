// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { FeedItem, MoveItem } from "@obsidion/front-core"
import {
  entryLine,
  entryWords,
  moveWords,
  type WordsContext,
} from "../../../src/ui/activity/ActivityFeedEntry/entryWords"
import { fmt } from "../../../src/lib/fmt"
import { activityStatus } from "../../../src/ui/activity/activityView"
import { shortAddr, shortL1Addr } from "../../../src/ui/parts/format"
import copy from "../../../src/ui/activity/ActivityFeedEntry/ActivityFeedEntry.copy"
import moveCopy from "@obsidion/wallet-features/savings/savingsMove.copy"
import moveRowCopy from "@obsidion/wallet-features/savings/SavingsMoveRow/SavingsMoveRow.copy"

const at = (hour: number, minute: number) => new Date(2026, 10, 30, hour, minute).getTime()
const DOLLAR = 10n ** 18n
const WALLET = "0x8d2F3a1b6c9e0d4f7a2b5c8e1d3f6a9b0c2e41c9"
const RAINBOW = "0x5c1A9e3b7d2f4a6c8e0b1d3f5a7c9e2b4d6f7e02"

const item = (fields: Record<string, unknown>) =>
  ({ id: "id", ts: at(9, 12), direction: "out", pending: false, ...fields } as unknown as FeedItem)

const ctx = (eta?: { remaining: boolean; seconds: number }): WordsContext =>
  ({
    host: {
      chainName: () => "Base",
      movePrice: () => undefined,
      savingsEta: () => eta,
      depositDecimals: () => 18,
      upgradePricing: {},
    },
    config: {},
    vaults: new Map([["usds", { name: "USDS", coin: "usds.svg" }]]),
  } as unknown as WordsContext)

/** What a row shows: its title, the line under it, and its figure. */
const row = (feedItem: FeedItem, context = ctx()) => {
  const words = entryWords(feedItem, context)
  return [words.title, entryLine(words, activityStatus(feedItem), feedItem.ts), words.amount]
}

const tx = (status: string, fields: Record<string, unknown> = {}) =>
  item({
    kind: "tx",
    pending: status === "pending",
    tx: { action: "send", status, toTag: "cyphergirl", timestamp: at(9, 12) },
    amount: { atomic: 45n * DOLLAR, decimals: 18 },
    ...fields,
  })

const move = (direction: "in" | "out", state: string, holdingId = "usds") =>
  item({
    kind: "move",
    direction: direction === "in" ? "out" : "in",
    pending: state !== "done",
    ts: direction === "in" ? at(9, 12) : at(14, 20),
    move: { holdingId, direction, amount: 2000n * DOLLAR, phase: "done" },
    state: { kind: state },
  }) as MoveItem

describe("entryWords", () => {
  it("titles a send by the person and puts its state under it", () => {
    expect(row(tx("pending"))).toEqual(["@cyphergirl", "Sending…", "-$45.00"])
    expect(row(tx("failed", { ts: at(9, 12) }))).toEqual([
      "@cyphergirl",
      "Failed · 09:12",
      "-$45.00",
    ])
  })

  it("titles a withdrawal by where it went, with the address before the time", () => {
    const withdrawal = item({
      kind: "withdrawal",
      ts: at(16, 5),
      record: {
        phase: "done",
        recipient: RAINBOW,
        recipientAlias: "Rainbow",
        amount: "300",
        tokenDecimals: 18,
      },
      delayed: false,
    })
    expect(row(withdrawal)).toEqual(["Rainbow", `${shortL1Addr(RAINBOW)} · 16:05`, "-$300.00"])
    const plain = item({
      kind: "withdrawal",
      ts: at(16, 5),
      record: { phase: "done", recipient: RAINBOW, amount: "300", tokenDecimals: 18 },
      delayed: false,
    })
    expect(row(plain)[0]).toBe("Ethereum")
  })

  it("shows every figure with cents and a thousands separator", () => {
    const withdrawal = item({
      kind: "withdrawal",
      record: { phase: "done", recipient: RAINBOW, amount: "1000.02", tokenDecimals: 18 },
      delayed: false,
    })
    expect(row(withdrawal)[2]).toBe("-$1,000.02")
    const recovery = item({
      kind: "deposit",
      direction: "in",
      intent: "deposit",
      record: { phase: "claimed", walletAddress: WALLET, amount: "8400", tokenSymbol: "USDC" },
      offer: { action: "recover" },
    })
    expect(row(recovery)[2]).toBe("$8,400.00")
  })

  it("titles a send to a bare address by the short address", () => {
    expect(row(tx("success", { tx: { action: "send", status: "success", to: WALLET } }))[0]).toBe(
      shortAddr(WALLET),
    )
  })

  it("titles a deposit by its source, and a deposit that waits on a sweep says so", () => {
    const deposit = (offer: unknown) =>
      item({
        kind: "deposit",
        direction: "in",
        ts: at(9, 30),
        intent: "deposit",
        record: { phase: "claimed", walletAddress: WALLET, amount: "120", tokenSymbol: "USDC" },
        offer,
      })
    const [title, line] = row(deposit(null))
    expect([title, line]).toEqual(["Ethereum", `${shortL1Addr(WALLET)} · 09:30`])
    const words = entryWords(deposit({ action: "sweep" }), ctx())
    expect(words.sweep).toBe(true)
    expect(entryLine(words, "inProgress", at(9, 30))).toBe(
      `${copy.status.sweepNeeded} · ${shortL1Addr(WALLET)} · 09:30`,
    )
    expect(entryWords(deposit({ action: "recover" }), ctx()).sweep).toBeUndefined()
  })

  it("titles a vault move by its vault, says which way it went, and shows no sign", () => {
    expect(row(move("in", "done"))).toEqual([
      "USDS vault",
      "Moved from Wallet · 09:12",
      "$2,000.00",
    ])
    expect(row(move("out", "done"))[1]).toBe(
      fmt(copy.withTime, { status: copy.move.movedToWallet, time: "14:20" }),
    )
    expect(row(move("in", "pending"), ctx({ remaining: true, seconds: 25 * 60 }))).toEqual([
      "USDS vault",
      "Moving from Wallet · About 25 min left",
      "$2,000.00",
    ])
    expect(row(move("in", "pending"))[1]).toBe(copy.move.movingFromWallet)
    expect(entryWords(move("in", "done"), ctx())).toMatchObject({ coin: "usds.svg", neutral: true })
    expect(row(move("in", "done", "unknown"))[0]).toBe("Savings")
  })

  it("keeps the sign on a move as the Savings account sees it", () => {
    const words = moveWords(move("in", "done") as MoveItem, "savings", ctx())
    expect(words).toMatchObject({ title: "USDS vault", amount: "+$2,000.00" })
    expect(words.neutral).toBeUndefined()
  })

  it("titles a tag purchase by the tag and names the kind in the line", () => {
    const purchase = item({ kind: "tagPurchase", tag: "nightowl", price: 5n * DOLLAR })
    expect(row(purchase)).toEqual(["@nightowl", "Tag purchase · 09:12", "-$5.00"])
  })

  it("titles a vault switch as a switch of savings, routed by asset, unsigned on either account", () => {
    const vaults = new Map([
      ["usds", { name: "USDS" }],
      ["steak", { name: "Steakhouse", coin: "steak.svg" }],
    ])
    const switchCtx = (state: string) => {
      const base = ctx(state === "done" ? undefined : { remaining: true, seconds: 25 * 60 })
      const price = (assetSymbol: string) => ({
        assetSymbol,
        sharePrice: DOLLAR,
        shareDecimals: 18,
        assetDecimals: 18,
        shareSymbol: `s${assetSymbol}`,
      })
      return {
        ...base,
        vaults,
        host: {
          ...base.host,
          movePrice: (holdingId: string) => price(holdingId === "steak" ? "USDC" : "USDS"),
        },
      } as unknown as WordsContext
    }
    const swap = (state: string) =>
      item({
        kind: "move",
        direction: "out",
        pending: state !== "done",
        move: {
          holdingId: "usds",
          intoHoldingId: "steak",
          direction: "out",
          amount: 500n * DOLLAR,
        },
        state: { kind: state },
      }) as MoveItem
    const done = entryWords(swap("done"), switchCtx("done"))
    const route = fmt(moveRowCopy.switchRoute, { from: "USDS", to: "USDC" })
    expect(done).toMatchObject({ title: moveRowCopy.switched, coin: "steak.svg", neutral: true })
    expect(entryLine(done, "completed", at(9, 12))).toBe(
      fmt(copy.withTime, { status: route, time: "09:12" }),
    )
    const moving = entryWords(swap("pending"), switchCtx("pending"))
    expect(moving.title).toBe(moveRowCopy.switched)
    expect(entryLine(moving, "inProgress", at(9, 12))).toBe(
      `${moveCopy.switching} · About 25 min left`,
    )
    expect(moveWords(swap("done"), "savings", switchCtx("done")).amount).not.toMatch(/^[+-]/)
  })
})
