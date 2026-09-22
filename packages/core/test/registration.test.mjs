import assert from "node:assert/strict"
import { test } from "node:test"
import { registrationFloor } from "../dist/constants/index.js"

const dai = (n) => BigInt(Math.round(n * 100)) * 10n ** 16n
const CUT = dai(0.1)

test("the minimum binds the floor while it exceeds the cut", () => {
  assert.equal(registrationFloor({ min: dai(9.5), fee: dai(4.9) }, CUT), dai(14.4))
  assert.equal(registrationFloor({ min: dai(4.4), fee: dai(0.5) }, CUT), dai(4.9))
})

test("the cut binds the floor once the minimum falls to it", () => {
  assert.equal(registrationFloor({ min: dai(0.1), fee: dai(0.5) }, CUT), dai(0.6) + 1n)
  assert.equal(registrationFloor({ min: 0n, fee: dai(0.5) }, CUT), dai(0.6) + 1n)
})

test("a minimum one wei over the cut is the one that binds", () => {
  const min = CUT + 1n
  assert.equal(registrationFloor({ min, fee: dai(0.5) }, CUT), dai(0.5) + min)
})
