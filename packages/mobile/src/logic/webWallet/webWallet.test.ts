import assert from "node:assert/strict"
import { test } from "node:test"
import { webWalletUrl } from "./webWallet.ts"

test("mainnet opens the production web wallet, and every other network staging's", () => {
  assert.equal(webWalletUrl("mainnet"), "https://wallet.zk.money")
  assert.equal(webWalletUrl("testnet"), "https://wallet.staging.zk.money")
  assert.equal(webWalletUrl(undefined), "https://wallet.staging.zk.money")
})
