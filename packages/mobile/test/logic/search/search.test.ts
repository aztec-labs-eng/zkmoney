import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import {
  exampleL1WalletName,
  exampleTag,
  isPaste,
  settingsOffered,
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

test("offers every setting found, and Log out only where the menu offers it", () => {
  const found = ["darkMode", "logOut"] as const
  assert.deepEqual(settingsOffered(found, { logOut: true }), ["darkMode", "logOut"])
  assert.deepEqual(settingsOffered(found, { logOut: false }), ["darkMode"])
})
