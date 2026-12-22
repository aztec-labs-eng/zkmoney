import assert from "node:assert/strict"
import { test } from "node:test"
import type { InvestDepositView } from "@obsidion/mobile-engine/protocol"
import { investDepositStage, investGone } from "../../../src/logic/invest/invest.ts"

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
  const invest = { available: true, complete: true, failed: false, lines: [eth] }
  assert.equal(investGone(invest, "eth"), false)
  assert.equal(investGone(invest, "delisted"), true)
  assert.equal(investGone({ ...invest, complete: false, lines: [] }, "eth"), false)
  assert.equal(investGone({ ...invest, complete: false, failed: true, lines: [] }, "eth"), true)
  assert.equal(investGone(undefined, "eth"), false)
})
