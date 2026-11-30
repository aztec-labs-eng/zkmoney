import assert from "node:assert/strict"
import { test } from "node:test"
import {
  isEthAddress,
  shortAddress,
  walletChat,
  walletNameAsWord,
  walletSpelled,
  walletsNamed,
} from "./withdraw.ts"
import type { ActivityItem } from "@obsidion/mobile-engine/protocol"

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

test("finds a wallet by any part of its name without its punctuation, the one spelled out first", () => {
  const card = { address: "0x1", name: "ether.fi Cash" }
  const etherfi = { address: "0x2", name: "Etherfi" }
  const unnamed = { address: "0x3" }
  assert.deepEqual(walletsNamed([card, etherfi, unnamed], "etherfi"), [etherfi, card])
  assert.deepEqual(walletsNamed([card, unnamed], "etherfic"), [card])
  assert.deepEqual(walletsNamed([card, unnamed], "rainbow"), [])
  const box = { address: "0x4", name: "Cashbox" }
  assert.deepEqual(walletsNamed([card, box, etherfi], "cash"), [box, card])
  assert.deepEqual(walletsNamed([card, unnamed], ".."), [])
})

test("Enter takes only a wallet whose whole name was typed, and only one", () => {
  const card = { address: "0x1", name: "ether.fi Cash" }
  const etherfi = { address: "0x2", name: "Etherfi" }
  assert.equal(walletSpelled([card, etherfi], "ether.fi"), etherfi)
  assert.equal(walletSpelled([card, etherfi], "ether"), undefined)
  assert.equal(walletSpelled([etherfi, { address: "0x3", name: "ether-fi" }], "etherfi"), undefined)
  assert.equal(walletSpelled([{ address: "0x4", name: "💳" }], "..."), undefined)
})

test("a typed send or withdrawal reads a saved wallet's name with spaces as one word, and no other name", () => {
  const wallets = [
    { address: "0x1", name: "Meta Test" },
    { address: "0x2", name: "ether.fi Cash" },
    { address: "0x3" },
  ]
  const cases: [string, string][] = [
    ["send 25 to Meta Test", "send 25 to metatest"],
    ["withdraw 25 to ether.fi Cash ", "withdraw 25 to etherficash"],
    ["pay 25 to meta te", "pay 25 to metate"],
    ["send 25 to meta", "send 25 to meta"],
    ["send 25 to ada smith", "send 25 to ada smith"],
    ["send 25 to @ada", "send 25 to @ada"],
  ]
  for (const [typed, read] of cases) assert.equal(walletNameAsWord(typed, wallets), read, typed)
  assert.equal(walletSpelled(wallets, "metatest"), wallets[0])
})

test("a wallet's chat holds the withdrawals to it and the deposits from it, oldest first", () => {
  const l1Wallet = "0xAbC"
  const base = { pending: false, title: "", amount: "$1" }
  const items: ActivityItem[] = [
    {
      ...base,
      id: "out",
      ts: 2,
      direction: "out",
      kind: "withdrawal",
      state: "success",
      address: "0xabc",
    },
    { ...base, id: "in", ts: 1, direction: "in", kind: "deposit", from: "0xABC" },
    { ...base, id: "other", ts: 3, direction: "in", kind: "deposit", from: "0xdef" },
    { ...base, id: "unread", ts: 4, direction: "in", kind: "deposit" },
  ]
  const chat = l1WalletChat(items, l1Wallet, 10)
  assert.deepEqual(
    chat.map((line) => [line.item.id, line.side]),
    [
      ["in", "left"],
      ["out", "right"],
    ],
  )
})
