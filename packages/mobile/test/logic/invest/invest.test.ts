import assert from "node:assert/strict"
import { test } from "node:test"
import type { InvestDepositView } from "@obsidion/mobile-engine/protocol"
import { investDepositStage } from "../../../src/logic/invest/invest.ts"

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
