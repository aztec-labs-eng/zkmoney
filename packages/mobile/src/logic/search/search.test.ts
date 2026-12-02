import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineContact } from "@obsidion/mobile-engine/protocol"
import { exampleL1WalletName, exampleTag } from "./search.ts"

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
