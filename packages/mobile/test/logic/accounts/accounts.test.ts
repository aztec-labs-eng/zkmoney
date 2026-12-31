import assert from "node:assert/strict"
import { test } from "node:test"
import type { Figure } from "../../../src/logic/amount/amount.ts"
import {
  investAccount,
  savingsAccount,
  savingsInTotal,
  totalValue,
  walletFigure,
  type SavingsAccount,
} from "../../../src/logic/accounts/accounts.ts"
import type { WalletAccount } from "../../../src/logic/engineClient/engineClient.ts"
import type {
  EngineBalance,
  EngineInvest,
  EngineInvestLine,
  EngineSavings,
} from "@obsidion/mobile-engine/protocol"

/** $1,234.567891 in a 6-decimal token. */
const WALLET: Figure = { atomic: "1234567891", decimals: 6, complete: true }
/** $10.999 in an 18-decimal token. */
const HELD: Figure = { atomic: "10999000000000000000", decimals: 18, complete: true }
const SAVINGS: SavingsAccount = { value: HELD, earning: "Earning 4.5% combined" }

/** The page's Savings: $12,406.80, earning 4.46% across its vaults, at most 4.75% for a move in. */
const PAGE_SAVINGS: EngineSavings = {
  shown: true,
  complete: true,
  balance: { atomic: "12406800000", decimals: 6 },
  rate: "44600000000000000",
  rateText: "4.5%",
  offered: "47500000000000000",
  offeredText: "4.8%",
  lines: [],
}
const holding = (savings?: Partial<EngineSavings>) =>
  ({ tag: "maya", ...(savings && { savings: { ...PAGE_SAVINGS, ...savings } }) } as WalletAccount)

test("Accounts lists Savings only while the page says Savings shows", () => {
  assert.equal(savingsAccount(undefined), undefined)
  assert.equal(savingsAccount(holding()), undefined)
  assert.equal(savingsAccount(holding({ shown: false })), undefined)
})

test("Savings' row shows what it holds and its combined rate, or the best rate while nothing earns", () => {
  const cases: [string, Partial<EngineSavings>, SavingsAccount][] = [
    [
      "earning",
      {},
      {
        value: { atomic: "12406800000", decimals: 6, complete: true },
        earning: "Earning 4.5% combined",
      },
    ],
    [
      "nothing earns yet",
      { rate: undefined, rateText: undefined },
      {
        value: { atomic: "12406800000", decimals: 6, complete: true },
        earning: "Earn up to 4.8%",
      },
    ],
    [
      "no vault read yet",
      {
        complete: false,
        balance: undefined,
        rate: undefined,
        rateText: undefined,
        offered: undefined,
        offeredText: undefined,
      },
      {},
    ],
    [
      "a vault still unread",
      { complete: false },
      {
        value: { atomic: "12406800000", decimals: 6, complete: false },
        earning: "Earning 4.5% combined",
      },
    ],
  ]
  for (const [what, savings, row] of cases)
    assert.deepEqual(savingsAccount(holding(savings)), row, what)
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
  const climbing = { ...SAVINGS, value: { ...HELD, complete: false } }
  assert.equal(totalValue(WALLET, climbing)?.complete, false)
  assert.equal(totalValue({ ...WALLET, complete: false }, SAVINGS)?.complete, false)
  assert.deepEqual(totalValue(WALLET, { earning: "Earn up to 4.8%" }), {
    atomic: "123456",
    decimals: 2,
    complete: false,
  })
})

test("Total value shows no $0 while an account's figure is still loading", () => {
  const empty = { ...WALLET, atomic: "0" }
  const zero = { atomic: "0", decimals: 2, complete: true }
  assert.equal(totalValue(empty, { earning: "Earn up to 4.8%" }), undefined)
  assert.deepEqual(totalValue(empty, { value: { ...HELD, atomic: "0" } }), zero)
})

test("the Wallet shows no $0 until the account's past deposits are read", () => {
  const wallet = (balance?: EngineBalance) => ({ tag: "maya", balance } as WalletAccount)
  const empty = { atomic: "0", decimals: 18, symbol: "DAI", complete: false }
  const rebuilding = { ...empty, rebuilding: true as const }
  assert.equal(walletFigure(undefined), undefined)
  assert.equal(walletFigure(wallet()), undefined)
  assert.equal(walletFigure(wallet(rebuilding)), undefined)
  // A deposit on its way leaves the $0 up until it lands.
  assert.equal(walletFigure(wallet(empty)), empty)

  assert.equal(totalValue(rebuilding, undefined), undefined)
  assert.equal(totalValue(rebuilding, { value: { ...HELD, atomic: "0" } }), undefined)
  assert.deepEqual(totalValue(rebuilding, SAVINGS), {
    atomic: "1099",
    decimals: 2,
    complete: false,
  })
})

test("Total value climbs until Savings is read, before the page says Savings shows", () => {
  const unlisted = { shown: false, complete: true, lines: [] }
  for (const reading of [{ rebuilding: true as const }, { complete: false }]) {
    const savings = savingsInTotal(holding({ ...unlisted, ...reading }))
    assert.equal(totalValue({ ...WALLET, atomic: "0" }, savings), undefined)
    assert.equal(totalValue(WALLET, savings)?.complete, false)
  }
  assert.equal(savingsInTotal(holding(unlisted)), undefined)
  assert.equal(savingsInTotal(undefined), undefined)
})

/** The page's Invest: 0.05 ETH worth $100, with the profile's name for it. */
const ETH_LINE: EngineInvestLine = {
  id: "eth",
  symbol: "ETH",
  words: { name: "Ether", about: "", priceFrom: "DefiLlama", risk: "" },
  decimals: 18,
}
const TOTAL = { atomic: "100000000000000000000", decimals: 18, complete: true }
const investing = (invest: Partial<EngineInvest>) =>
  ({
    tag: "maya",
    invest: {
      available: true,
      complete: true,
      failed: false,
      total: TOTAL,
      lines: [ETH_LINE],
      ...invest,
    },
  } as WalletAccount)

test("Accounts lists Invest only once the page has an asset to show", () => {
  assert.equal(investAccount(holding()), undefined)
  assert.equal(investAccount(investing({ available: false })), undefined)
  assert.deepEqual(investAccount(investing({})), { value: TOTAL, note: "Ether" })
})

test("Total value adds Invest beside Savings, and keeps the rest while Invest has no figure", () => {
  const invest = { value: { atomic: "10000", decimals: 2, complete: true } }
  assert.deepEqual(totalValue(WALLET, SAVINGS, invest), {
    atomic: "134555",
    decimals: 2,
    complete: true,
  })
  assert.deepEqual(totalValue(WALLET, SAVINGS, {}), {
    atomic: "124555",
    decimals: 2,
    complete: false,
  })
})

test("ETH with no price leaves Total value at the rest and settled, and its row says why", () => {
  const unpriced = investAccount(
    investing({ total: undefined, lines: [{ ...ETH_LINE, unpriced: true }] }),
  )
  assert.deepEqual(unpriced, { noValue: "unpriced", note: "Ether" })
  const rest = { atomic: "124555", decimals: 2, complete: true }
  assert.deepEqual(totalValue(WALLET, SAVINGS, unpriced), rest)
  // The Wallet's own balance can still climb.
  assert.equal(totalValue({ ...WALLET, complete: false }, SAVINGS, unpriced)?.complete, false)
  const failed = investAccount(
    investing({ total: undefined, complete: false, failed: true, lines: [] }),
  )
  assert.deepEqual(failed, { noValue: "failed" })
  assert.deepEqual(totalValue(WALLET, SAVINGS, failed), rest)
  // A price still being read keeps the total climbing.
  const reading = investAccount(investing({ total: undefined }))
  assert.equal(totalValue(WALLET, SAVINGS, reading)?.complete, false)
})
