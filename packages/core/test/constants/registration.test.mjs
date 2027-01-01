import assert from "node:assert/strict"
import { test } from "node:test"
import {
  goldenTicketQuote,
  registrationFloor,
  registrationTagPrice,
} from "../../dist/constants/index.js"

const dai = (n) => BigInt(Math.round(n * 100)) * 10n ** 16n

test("the floor is the fee plus the minimum", () => {
  assert.equal(registrationFloor({ min: dai(9.5), fee: dai(4.9) }), dai(14.4))
  assert.equal(registrationFloor({ min: dai(4.4), fee: dai(0.5) }), dai(4.9))
})

test("a tag's price is what its signed fee carries above the 0.5 every registration pays", () => {
  assert.equal(registrationTagPrice(dai(4.25)), dai(3.75))
  assert.equal(registrationTagPrice(dai(0.5)), 0n)
  assert.equal(registrationTagPrice(0n), 0n)
})

const DEDUCTIONS = {
  withdrawalFee: dai(0.2),
  proverTip: dai(1),
  bridgeRemainder: dai(0.01),
}
const ticket = (min) => goldenTicketQuote({ min, fee: dai(0.5) }, DEDUCTIONS)

test("a ticket burn funds the fee, the remainder, the withdrawal fee and the prover tip", () => {
  const quote = ticket(0n)
  assert.equal(quote.sipaTarget, dai(0.51))
  assert.equal(quote.burn, dai(1.71))
  assert.equal(quote.returned, dai(0.01))
})

test("a minimum above the remainder is funded once, not on top of it", () => {
  const quote = ticket(dai(1))
  assert.equal(quote.sipaTarget, dai(1.5))
  assert.equal(quote.burn, dai(2.7))
  assert.equal(quote.returned, dai(1))
})

test("the floor binds the target once the remainder falls under one wei", () => {
  const quote = goldenTicketQuote(
    { min: 0n, fee: dai(0.5) },
    { ...DEDUCTIONS, bridgeRemainder: 0n },
  )
  assert.equal(quote.sipaTarget, dai(0.5) + 1n)
  assert.equal(quote.returned, 1n)
})
