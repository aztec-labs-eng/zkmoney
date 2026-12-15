import assert from "node:assert/strict"
import { test } from "node:test"
import {
  atomic,
  checkSend,
  maxSend,
  youGet,
} from "../../../src/logic/walletDeposit/walletDeposit.ts"

const SEND = { fee: "0.5", min: "1.5", max: "1000" }

test("atomic reads a decimal string in a token's base units", () => {
  assert.equal(atomic("500", 6), 500_000_000n)
  assert.equal(atomic("0,25", 6), 250_000n)
  assert.equal(atomic("1.0000001", 6), undefined)
})

test("checkSend holds the amount within the offer and the balance", () => {
  assert.equal(checkSend("", SEND, 6, "100"), "blank")
  assert.equal(checkSend("1.499", SEND, 6, "100"), "places")
  assert.equal(checkSend("1.49", SEND, 6, "100"), "below")
  assert.equal(checkSend("1.5", SEND, 6, "100"), "ok")
  assert.equal(checkSend("100.01", SEND, 6, "100"), "over")
  assert.equal(checkSend("1000.01", SEND, 6, "5000"), "overLimit")
  assert.equal(checkSend("500", SEND, 6), "ok")
})

test("youGet takes the fee off, and maxSend stops at the lower of balance and limit", () => {
  assert.equal(youGet("500", SEND.fee, 6), "499.50")
  assert.equal(youGet("0.5", SEND.fee, 6), undefined)
  assert.equal(maxSend(SEND, 6, "1500.437"), "1000.00")
  assert.equal(maxSend(SEND, 6, "42.129"), "42.12")
})
