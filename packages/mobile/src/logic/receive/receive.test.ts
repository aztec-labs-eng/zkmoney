import assert from "node:assert/strict"
import { test } from "node:test"
import type { WalletAccount } from "../engineClient/engineClient.ts"
import {
  addressParts,
  depositView,
  funded,
  onItsWay,
  searchTokens,
  unfunded,
} from "./receive.ts"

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

test("an account is funded once it holds money or has moved some", () => {
  const account = (atomic: string, items: number) =>
    ({
      balance: { atomic, complete: false },
      activity: { items: Array.from({ length: items }), complete: false },
    }) as unknown as WalletAccount
  assert.equal(funded(account("1", 0)), true)
  assert.equal(funded(account("0", 1)), true)
  assert.equal(funded(account("0", 0)), false)
  assert.equal(funded(undefined), false)
})

test("follows a deposit on its way until the balance holds it, and none still waiting", () => {
  assert.equal(onItsWay(undefined), undefined)
  assert.equal(onItsWay([{ address: "0xa", stage: "waiting" }]), undefined)
  assert.equal(onItsWay([{ address: "0xa", stage: "stuck" }]), undefined)
  assert.equal(
    onItsWay([
      { address: "0xa", stage: "waiting" },
      { address: "0xb", stage: "arriving" },
    ]),
    "arriving",
  )
  assert.equal(onItsWay([{ address: "0xa", stage: "added" }]), "added")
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
