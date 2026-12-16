import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineInvest, InvestDepositView } from "@obsidion/mobile-engine/protocol"
import { investDepositOptions, investDepositStage } from "../../../src/logic/invest/invest.ts"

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

test("Add money offers each listed investing asset, and none while the account registers", () => {
  const invest: EngineInvest = {
    available: true,
    complete: true,
    failed: false,
    lines: [
      { id: "eth", symbol: "ETH", decimals: 18 },
      { id: "old", symbol: "OLD", decimals: 18, delisted: true },
    ],
  }
  assert.deepEqual(
    investDepositOptions(invest, false).map((l) => l.id),
    ["eth"],
  )
  assert.deepEqual(investDepositOptions(invest, true), [])
  // Until Invest shows, as its own Deposit waits for the first balance read.
  assert.deepEqual(investDepositOptions({ ...invest, available: false }, false), [])
  assert.deepEqual(investDepositOptions(undefined, false), [])
})
