import assert from "node:assert/strict"
import { test } from "node:test"
import type { Figure } from "../../../src/logic/amount/amount.ts"
import {
  savingsAccount,
  totalValue,
  type SavingsAccount,
} from "../../../src/logic/accounts/accounts.ts"
import type { WalletAccount } from "../../../src/logic/engineClient/engineClient.ts"

/** $1,234.567891 in a 6-decimal token. */
const WALLET: Figure = { atomic: "1234567891", decimals: 6, complete: true }
/** $10.999 in an 18-decimal token. */
const SAVINGS: SavingsAccount = {
  value: { atomic: "10999000000000000000", decimals: 18, complete: true },
  earning: "Earning 4.5% combined",
}

test("the page reports no Savings, so Accounts has none to list", () => {
  assert.equal(savingsAccount(undefined), undefined)
  assert.equal(savingsAccount({ tag: "maya" } as WalletAccount), undefined)
})

test("with no Savings, Total value is the Wallet's balance", () => {
  assert.equal(totalValue(WALLET, undefined), WALLET)
  assert.equal(totalValue(undefined, undefined), undefined)
})

test("Total value adds each account as its row shows it, floored to the cent", () => {
  assert.deepEqual(totalValue(WALLET, SAVINGS), { atomic: "124555", decimals: 2, complete: true })
})

test("Total value waits for the Wallet, and can still climb while either account can", () => {
  assert.equal(totalValue(undefined, SAVINGS), undefined)
  const climbing = { ...SAVINGS, value: { ...SAVINGS.value, complete: false } }
  assert.equal(totalValue(WALLET, climbing)?.complete, false)
  assert.equal(totalValue({ ...WALLET, complete: false }, SAVINGS)?.complete, false)
})
