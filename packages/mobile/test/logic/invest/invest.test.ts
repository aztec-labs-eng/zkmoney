import assert from "node:assert/strict"
import { test } from "node:test"
import type { InvestDepositView } from "@obsidion/mobile-engine/protocol"
import {
  investDepositStage,
  investFailureWords,
  investGone,
  investNoTotal,
} from "../../../src/logic/invest/invest.ts"

const view = (over: Partial<InvestDepositView> = {}): InvestDepositView => ({
  id: "eth",
  address: "0x00000000000000000000000000000000000000Ab",
  ...over,
})

test("the Invest deposit page keeps the address until funds arrive, then follows them to Invest", () => {
  assert.equal(investDepositStage(false, undefined), "copy")
  assert.equal(investDepositStage(true, view()), "waiting")
  assert.equal(investDepositStage(true, view({ funded: true, arriving: "0.099 WETH" })), "arriving")
  assert.equal(investDepositStage(false, view({ funded: true, overLimit: true })), "limit")
  // A deposit credited after funds over the limit were recovered shows as added.
  assert.equal(investDepositStage(true, view({ funded: true, arrived: "0.099 WETH" })), "added")
})

test("an asset is gone once Invest's assets are read without it, not while they are unread", () => {
  const eth = { id: "eth", symbol: "ETH", decimals: 18 }
  const invest = { open: true, available: true, complete: true, failed: false, lines: [eth] }
  assert.equal(investGone(invest, "eth"), false)
  assert.equal(investGone(invest, "delisted"), true)
  assert.equal(investGone({ ...invest, complete: false, lines: [] }, "eth"), false)
  assert.equal(investGone({ ...invest, complete: false, failed: true, lines: [] }, "eth"), true)
  assert.equal(investGone(undefined, "eth"), false)
})

test("Invest says why it has no total only once none is loading", () => {
  const eth = { id: "eth", symbol: "ETH", decimals: 18 }
  const invest = { open: true, available: true, complete: true, failed: false, lines: [eth] }
  const unpriced = { ...eth, unpriced: true as const }
  const total = { atomic: "0", decimals: 18, complete: true }
  assert.equal(investNoTotal(undefined), undefined)
  // The price is still being read.
  assert.equal(investNoTotal(invest), undefined)
  assert.equal(investNoTotal({ ...invest, total }), undefined)
  assert.equal(investNoTotal({ ...invest, lines: [eth, unpriced] }), "unpriced")
  assert.equal(investNoTotal({ ...invest, complete: false, lines: [] }), undefined)
  assert.equal(investNoTotal({ ...invest, complete: false, failed: true, lines: [] }), "failed")
})

test("a withdrawal that never reached the network says its money didn't move", () => {
  const words = {
    quoteChanged: "Fees went up. Nothing was sent.",
    overspent: "Not enough.",
    overLimit: "Over 10 ETH.",
    failed: "Your ETH is still in Investments.",
    nothingSent: "Nothing was sent.",
  }
  const cases: [code: string, said: string][] = [
    ["move.quoteChanged", "Fees went up. Nothing was sent."],
    ["move.overspent", "Not enough. Nothing was sent."],
    ["move.overNetworkLimit", "Over 10 ETH. Nothing was sent."],
    ["tx.failed", "Your ETH is still in Investments."],
    ["sponsorship.paused", "General. Nothing was sent."],
    // The page went away before it answered, so the withdrawal may still finish.
    ["wallet.lost", "General"],
  ]
  for (const [code, said] of cases)
    assert.equal(investFailureWords({ code }, words, "General"), said, code)
})
