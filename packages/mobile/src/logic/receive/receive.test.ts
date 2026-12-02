import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import type { WalletAccount } from "../engineClient/engineClient.ts"
import { addressParts, depositView, paidRequest, searchTokens, unfunded } from "./receive.ts"

test("an account is unfunded while its balance is $0 and it has no activity, both read in full", () => {
  const account = (atomic: string, items: number, complete = true) =>
    ({
      balance: { atomic, complete },
      activity: { items: Array.from({ length: items }), complete },
    }) as unknown as WalletAccount
  assert.equal(unfunded(account("0", 0)), true)
  assert.equal(unfunded(account("1", 0)), false)
  assert.equal(unfunded(account("0", 1)), false)
  assert.equal(unfunded(account("0", 0, false)), false)
  assert.equal(unfunded(undefined), false)
})

test("shows the address to copy until it is copied, then waits", () => {
  assert.equal(depositView(false, undefined), "copy")
  assert.equal(depositView(true, undefined), "waiting")
  assert.equal(depositView(true, { address: "0xa", stage: "waiting" }), "waiting")
})

test("follows the deposit once funds arrive, copied or not", () => {
  assert.equal(depositView(false, { address: "0xa", stage: "arriving" }), "arriving")
  assert.equal(depositView(false, { address: "0xa", stage: "added" }), "added")
  assert.equal(depositView(true, { address: "0xa", stage: "stuck" }), "stuck")
})

test("finds tokens by symbol or name, in either case", () => {
  const tokens = [
    { symbol: "USDC", name: "USD Coin" },
    { symbol: "DAI", name: "Dai" },
  ]
  assert.deepEqual(searchTokens(tokens, ""), tokens)
  assert.deepEqual(searchTokens(tokens, " coin"), [tokens[0]])
  assert.deepEqual(searchTokens(tokens, "dai"), [tokens[1]])
  assert.deepEqual(searchTokens(tokens, "eth"), [])
})

test("picks out an address's first 7 and last 5 characters", () => {
  assert.deepEqual(addressParts("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"), {
    head: "0xd8dA6",
    middle: "BF26964aF9D7eEd9e03E53415D37aA",
    tail: "96045",
  })
  assert.deepEqual(addressParts("0x1234"), { head: "0x1234", middle: "", tail: "" })
})

test("a request link is paid once its paying transfer succeeds, or its request is paid", () => {
  const base = { ts: 0, direction: "in", pending: false, title: "", amount: "+$25.00" } as const
  const open: ActivityItem = { ...base, id: "r1", kind: "request", paid: false }
  const paid: ActivityItem = { ...open, paid: true }
  const transfer: ActivityItem = {
    ...base,
    id: "r1",
    kind: "transfer",
    state: "success",
    counterparty: {},
  }
  assert.equal(paidRequest([open], "r1"), undefined)
  assert.equal(paidRequest([paid], "r1"), paid)
  assert.equal(paidRequest([transfer], "r1"), transfer)
  assert.equal(paidRequest([transfer], "r2"), undefined)
  assert.equal(paidRequest([transfer], undefined), undefined)
  assert.equal(paidRequest([{ ...transfer, state: "pending" }], "r1"), undefined)
  assert.equal(paidRequest([{ ...transfer, state: "failed" }], "r1"), undefined)
})
