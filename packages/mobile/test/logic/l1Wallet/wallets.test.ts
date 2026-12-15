import assert from "node:assert/strict"
import { test } from "node:test"
import {
  pairingLink,
  shortWallet,
  WALLETS,
  walletGroups,
} from "../../../src/logic/l1Wallet/wallets.ts"

test("hands the pairing URI to the wallet's app, encoded", () => {
  const rainbow = WALLETS.find((w) => w.name === "Rainbow")!
  assert.equal(
    pairingLink(rainbow, "wc:abc@2?relay-protocol=irn&symKey=x"),
    "rainbow://wc?uri=wc%3Aabc%402%3Frelay-protocol%3Dirn%26symKey%3Dx",
  )
})

test("lists the installed wallets first, and each wallet once", () => {
  const { installed, popular } = walletGroups(new Set(["rainbow://"]))
  assert.deepEqual(
    installed.map((w) => w.name),
    ["Rainbow"],
  )
  assert.equal(installed.length + popular.length, WALLETS.length)
  assert.ok(!popular.some((w) => w.name === "Rainbow"))
})

test("shortens a wallet's address to its first and last four characters", () => {
  assert.equal(shortWallet("0x633c3D9e1d2B07F1aC0bD3eA2F1c4a9b7E2a5293"), "0x633c…5293")
})
