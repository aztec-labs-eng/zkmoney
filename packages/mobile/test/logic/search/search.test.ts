import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem, EngineContact } from "@obsidion/mobile-engine/protocol"
import {
  dateOrderOf,
  exampleL1WalletName,
  exampleTag,
  isPaste,
  searchRow,
  settingsOffered,
  suggestions,
} from "../../../src/logic/search/search.ts"
import { copy as searchCopy } from "../../../src/views/UniversalSearch/UniversalSearch.copy.ts"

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
  for (const [given, states] of cases) assert.deepEqual(searchRow(given).states, states)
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

test("suggests Send, Receive, Add money and Withdraw, and Add to Savings while Savings shows", () => {
  const words = searchCopy.examples
  assert.deepEqual(
    suggestions(words, { savings: false }).map(({ action }) => action),
    ["send", "receive", "addMoney", "withdraw"],
  )
  assert.deepEqual(
    suggestions(words, { savings: true }).map(({ action }) => action),
    ["send", "receive", "addMoney", "withdraw", "addToSavings"],
  )
})

test("starts a suggested send to the contact last paid, and a withdrawal to a wallet's name", () => {
  const words = searchCopy.examples
  const named = suggestions(words, { tag: "leo", l1WalletName: "Etherfi", savings: true })
  assert.deepEqual(
    named.map(({ example }) => example),
    [
      "send 10 to @leo",
      "request 20",
      "deposit usdc",
      "withdraw 20 to Etherfi",
      "add 50 to savings",
    ],
  )
  const bare = suggestions(words, { savings: false })
  assert.equal(bare[0]?.example, "send 10 to @…")
  assert.equal(bare[3]?.example, "withdraw 20")
})
