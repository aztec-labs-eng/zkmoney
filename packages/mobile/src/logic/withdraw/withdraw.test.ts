import assert from "node:assert/strict"
import { test } from "node:test"
import { isEthAddress, shortAddress } from "./withdraw.ts"

const ADDRESS = "0x7a3F9c21e84B0d5f6A12c3E9b74D08fA6e21C000"

test("takes 0x and 40 hex digits only", () => {
  assert.equal(isEthAddress(ADDRESS), true)
  assert.equal(isEthAddress(ADDRESS.slice(0, -1)), false)
  assert.equal(isEthAddress(` ${ADDRESS}`), false)
  assert.equal(isEthAddress(`${ADDRESS.slice(0, -1)}g`), false)
})

test("keeps the first six characters and the last four", () => {
  assert.equal(shortAddress(ADDRESS), "0x7a3F…C000")
})
