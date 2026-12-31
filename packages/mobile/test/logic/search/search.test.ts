import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  ActivityItem,
  EngineContact,
  EngineInvestLine,
} from "@obsidion/mobile-engine/protocol"
import { withRow } from "../../../src/logic/demo/demoRow.ts"
import {
  dateOrderOf,
  exampleL1WalletName,
  exampleTag,
  isPaste,
  pagesFound,
  searchRow,
  settingsOffered,
  suggestions,
} from "../../../src/logic/search/search.ts"

const contact = (tag: string): EngineContact => ({ tag, name: tag, address: `0x${tag}` })
const book = [contact("ana"), contact("ben"), contact("cleo")]

test("names the newest contact the account paid or was paid by", () => {
  assert.equal(exampleTag(book, ["ben", "ana"]), "ben")
})

test("skips a recent tag the book doesn't hold", () => {
  assert.equal(exampleTag(book, ["zoe", "ana"]), "ana")
})

test("names the newest contact before the recent tags are read, or when none is a contact", () => {
  assert.equal(exampleTag(book, undefined), "cleo")
  assert.equal(exampleTag(book, []), "cleo")
  assert.equal(exampleTag(book, ["zoe"]), "cleo")
})

test("names nobody with an empty book", () => {
  assert.equal(exampleTag([], ["zoe"]), undefined)
})

test("types the first named wallet", () => {
  const wallets = [
    { address: "0x1" },
    { address: "0x2", name: "My Ledger" },
    { address: "0x3", name: "Etherfi" },
  ]
  assert.equal(exampleL1WalletName(wallets), "My Ledger")
})

test("skips a name a typed withdrawal can't find, such as one made of symbols", () => {
  const wallets = [
    { address: "0x1", name: "🦊" },
    { address: "0x2", name: "vitalik.eth" },
  ]
  assert.equal(exampleL1WalletName(wallets), "vitalik.eth")
})

test("types no wallet when none is named", () => {
  assert.equal(exampleL1WalletName([{ address: "0x1" }]), undefined)
  assert.equal(exampleL1WalletName([]), undefined)
})

const PAYLINK = "https://zk.money/link#k1qx7d2"

test("a link that arrives whole in an empty field is pasted", () => {
  assert.equal(isPaste("", PAYLINK), true)
  assert.equal(isPaste("", "wallet.zk.money/pay/ana"), true)
})

test("a link pasted over another one, or over a selection of it, is pasted", () => {
  assert.equal(isPaste("https://zk.money/link#a8", PAYLINK), true)
  assert.equal(isPaste("@ana", PAYLINK), true)
})

test("text typed or deleted key by key is not pasted, wherever the key lands", () => {
  assert.equal(isPaste("https://zk.money/pay/an", "https://zk.money/pay/ana"), false)
  assert.equal(isPaste("https://zk.money/pay/ana", "https://zk.money/pay/an"), false)
  assert.equal(isPaste("https://zk.money/pay/aa", "https://zk.money/pay/ana"), false)
  assert.equal(isPaste("zk.mone", "zk.money"), false)
  assert.equal(isPaste("", "h"), false)
  assert.equal(isPaste("aa", "aaa"), false)
  assert.equal(isPaste("abc", "aXc"), false)
})

test("emptying the field is no paste", () => {
  assert.equal(isPaste(PAYLINK, ""), false)
})

const item = { id: "x", ts: 1, title: "@bob", amount: "$5.00" }
const out = { ...item, direction: "out", pending: false } as const
const into = { ...item, direction: "in", pending: false } as const

test("a status word finds an item in the Activity page's states, and failed by its row", () => {
  const cases: [ActivityItem, string[]][] = [
    [{ ...out, kind: "transfer", state: "success", counterparty: {} }, ["sent"]],
    [
      { ...out, pending: true, kind: "transfer", state: "pending", counterparty: {} },
      ["sent", "pending"],
    ],
    [{ ...into, kind: "transfer", state: "failed", counterparty: {} }, ["received", "failed"]],
    // An unpaid request moves no money, so it is neither sent nor received.
    [{ ...into, kind: "request", paid: false, link: true }, []],
    [{ ...into, kind: "request", paid: true, link: true }, ["received"]],
    [
      { ...out, label: "Expired", kind: "paylink", state: "success", created: true },
      ["sent", "failed"],
    ],
    [{ ...into, label: "Needs recovery", kind: "deposit" }, ["received", "failed"]],
    // A withdrawal whose money came back failed, though its badge says Recovered.
    [
      { ...out, label: "Recovered", kind: "withdrawal", state: "failed", address: "0x1" },
      ["sent", "failed"],
    ],
  ]
  for (const [given, states] of cases) assert.deepEqual(searchRow(withRow(given)).states, states)
})

test("the search reads the words an item's row shows", () => {
  const link = {
    ...out,
    kind: "paylink",
    state: "success",
    created: true,
    label: "Expired",
  } as const
  const { title, lead } = withRow(link).row
  assert.equal(searchRow(withRow(link)).status, `${title} ${lead}`)
})

test("reads a numeric date in the order the locale writes it", () => {
  const cases = [
    ["en-US", "month-first"],
    ["en-GB", "day-first"],
    ["de-DE", "day-first"],
    ["fr-CH", "day-first"],
    ["ja-JP", "month-first"],
    ["zh-CN", "month-first"],
  ] as const
  for (const [locale, order] of cases) assert.equal(dateOrderOf(locale), order, locale)
  // Hermes builds without formatToParts read the formatted text.
  const { formatToParts } = Intl.DateTimeFormat.prototype
  Reflect.deleteProperty(Intl.DateTimeFormat.prototype, "formatToParts")
  try {
    for (const [locale, order] of cases) assert.equal(dateOrderOf(locale), order, locale)
  } finally {
    Intl.DateTimeFormat.prototype.formatToParts = formatToParts
  }
})

test("reads a numeric date day first in a locale it can't read", () => {
  assert.equal(dateOrderOf("not a locale"), "day-first")
})

test("offers every setting found, and Log out only where the menu offers it", () => {
  const found = ["darkMode", "logOut"] as const
  assert.deepEqual(settingsOffered(found, { logOut: true }), ["darkMode", "logOut"])
  assert.deepEqual(settingsOffered(found, { logOut: false }), ["darkMode"])
})

const eth: EngineInvestLine = {
  id: "weth",
  symbol: "ETH",
  words: { name: "Ether", about: "", priceFrom: "", risk: "" },
  decimals: 18,
  coin: { symbol: "ETH", name: "Ether" },
}

test("finds Investments by its title or an asset it lists, while it has one to show", () => {
  const found = (query: string, invest?: EngineInvestLine[]) =>
    pagesFound(query, ["accounts"], "Investments", invest)
  for (const query of ["invest", "Investments ", "ETH", "eth", "ether"])
    assert.deepEqual(found(query, [eth]), ["accounts", "invest"], query)
  for (const query of ["", "vest", "savings"])
    assert.deepEqual(found(query, [eth]), ["accounts"], query)
  assert.deepEqual(found("invest"), ["accounts"])
  // Each word of a name finds it, as the shared search's own pages.
  const wrapped = { ...eth, symbol: "WBTC", words: { ...eth.words!, name: "Wrapped Bitcoin" } }
  assert.deepEqual(found("bitcoin", [wrapped]), ["accounts", "invest"])
})

test("suggests Send, Receive, Add money and Withdraw, with Savings and Investments while each shows", () => {
  const words = {
    send: "S @{tag}",
    sendAnyone: "S",
    request: "R",
    deposit: "D",
    withdraw: "W {name}",
    withdrawAny: "W",
    addToSavings: "A",
    depositCoin: "D {coin}",
  }
  const cases = [
    {
      given: { savings: false },
      want: [
        ["send", "S"],
        ["receive", "R"],
        ["addMoney", "D"],
        ["withdraw", "W"],
      ],
    },
    {
      given: { tag: "leo", l1WalletName: "Etherfi", savings: true },
      want: [
        ["send", "S @leo"],
        ["receive", "R"],
        ["addMoney", "D"],
        ["withdraw", "W Etherfi"],
        ["addToSavings", "A"],
      ],
    },
    {
      given: { savings: false, investCoin: "ETH" },
      want: [
        ["send", "S"],
        ["receive", "R"],
        ["addMoney", "D"],
        ["withdraw", "W"],
        ["invest", "D eth"],
      ],
    },
  ]
  for (const { given, want } of cases)
    assert.deepEqual(
      suggestions(words, given).map(({ action, example }) => [action, example]),
      want,
      JSON.stringify(given),
    )
})
