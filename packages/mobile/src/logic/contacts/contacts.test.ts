import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem, EngineContact } from "@obsidion/mobile-engine/protocol"
import { fill } from "../fill/fill.ts"
import type { TagCheck } from "../pay/pay.ts"
import { copy as days } from "../time/time.copy.ts"
import { copy } from "./contacts.copy.ts"
import {
  chatOf,
  counterpartyOf,
  filterContacts,
  headWords,
  lookupOf,
  personOf,
  recentOf,
  rowWords,
  type Person,
} from "./contacts.ts"

const ADA = `0x${"ad".repeat(32)}`
const BOB = `0x${"b0".repeat(32)}`
const ada: EngineContact = { tag: "ada", name: "Ada", address: ADA }
const bob: EngineContact = { tag: "bob", name: "bob", address: BOB, autoAdded: true }
const book = { all: [ada, bob], l1Wallets: [], recent: ["bob", "gone", "ada"], complete: true }

test("search matches a contact's name or tag, as typed", () => {
  assert.deepEqual(filterContacts(book.all, " @AD"), [ada])
  assert.deepEqual(filterContacts(book.all, "o"), [bob])
  assert.deepEqual(filterContacts(book.all, " "), [])
})

test("a contact reads as the name the user gave them, else as their tag", () => {
  const cases: [Pick<EngineContact, "tag" | "name">, string, string, string, string][] = [
    [ada, "Ada", fill(copy.fullTag, { tag: "ada" }), fill(copy.fullTag, { tag: "ada" }), "Ada"],
    [bob, "@bob", copy.domain, copy.dotDomain, "bob"],
    [{ tag: "cleo", name: "0xabc" }, "@cleo", copy.domain, copy.dotDomain, "cleo"],
  ]
  for (const [contact, title, row, head, initial] of cases) {
    assert.deepEqual(rowWords(contact), { title, subtitle: row, initial })
    assert.deepEqual(headWords(contact), { title, subtitle: head, initial })
  }
})

test("recent contacts follow the page's order, without anyone the book lost", () => {
  assert.deepEqual(recentOf(book, 4), [bob, ada])
  assert.deepEqual(recentOf(book, 1), [bob])
  assert.deepEqual(recentOf(undefined, 4), [])
})

test("search asks the registry only for a tag nobody in the book has, and says what it found", () => {
  const found = (typed: string): TagCheck => ({
    status: "payable",
    tag: "cleo",
    typed,
    address: "0xc1",
  })
  const cases: [string, TagCheck, ReturnType<typeof lookupOf>][] = [
    ["ada", found("ada"), { kind: "none" }],
    ["@Me", found("@Me"), { kind: "none" }],
    ["cleo", { status: "checking" }, { kind: "looking-up" }],
    ["cleo", found("cleo"), { kind: "add-offer", tag: "cleo", address: "0xc1" }],
    ["cleop", found("cleo"), { kind: "looking-up" }],
    ["dan", { status: "unknown", tag: "dan", typed: "dan" }, { kind: "not-found" }],
    [
      "eve",
      { status: "notUpgraded", tag: "eve", typed: "eve" },
      { kind: "not-upgraded", tag: "eve" },
    ],
    ["!!", { status: "invalid" }, { kind: "not-found" }],
    [
      "dan",
      { status: "failed", failure: { code: "wallet.notReady" } },
      { kind: "failed", failure: { code: "wallet.notReady" } },
    ],
  ]
  for (const [query, looked, panel] of cases) {
    assert.deepEqual(lookupOf(book.all, query, "me", looked), panel, query)
  }
})

test("a person is saved once the user adds them, not when a transfer filed them", () => {
  assert.deepEqual(personOf(book, { tag: "ada" }), { contact: ada, saved: true, address: ADA })
  assert.deepEqual(personOf(book, { tag: "bob" }), { contact: bob, saved: false, address: BOB })
  assert.deepEqual(personOf(book, { tag: "cleo", address: "0xc1" }), {
    contact: undefined,
    saved: false,
    address: "0xc1",
  })
})

const DEPOSIT = {
  id: "deposit",
  direction: "in",
  pending: false,
  title: "Deposit",
  amount: "+$5",
  kind: "deposit",
  deposit: { address: "0xs", stage: "added" },
} as const

const transfer = (
  id: string,
  ts: number,
  direction: "in" | "out",
  counterparty: { tag?: string; address?: string },
  state: "pending" | "success" | "failed" = "success",
  note?: string,
): ActivityItem => ({
  id,
  ts,
  direction,
  pending: state === "pending",
  title: "@ada",
  amount: direction === "in" ? "+$5.00" : "-$5.00",
  kind: "transfer",
  state,
  counterparty,
  ...(note && { note }),
})

test("a chat holds the transfers with the person's tag or account, oldest first", () => {
  const now = new Date(2026, 10, 15, 12).getTime()
  const at = (hour: number) => new Date(2026, 10, 15, hour, 5).getTime()
  const items: ActivityItem[] = [
    transfer("failed", at(11), "out", { tag: "ada" }, "failed"),
    transfer("pending", at(10), "out", { address: ADA.toUpperCase() }, "pending"),
    transfer("other", at(9), "in", { tag: "bob", address: BOB }),
    transfer("in", at(8), "in", { address: ADA }, "success", "lunch"),
    { ...DEPOSIT, ts: at(7) },
  ]
  const chat = chatOf(items, { tag: "ada", address: ADA }, now)
  assert.deepEqual(
    chat.map(({ item, day, side, state, label, amount, time, memo }) => ({
      id: item.id,
      day,
      side,
      state,
      label,
      amount,
      time,
      memo,
    })),
    [
      {
        id: "in",
        day: days.today,
        side: "left",
        state: "done",
        label: copy.chat.received,
        amount: "+$5.00",
        time: "08:05",
        memo: "lunch",
      },
      {
        id: "pending",
        day: days.today,
        side: "right",
        state: "pending",
        label: copy.chat.pending,
        amount: "-$5.00",
        time: copy.chat.pending,
        memo: undefined,
      },
      {
        id: "failed",
        day: days.today,
        side: "right",
        state: "failed",
        label: copy.chat.failed,
        amount: "-$5.00",
        time: copy.chat.failed,
        memo: undefined,
      },
    ],
  )
})

test("a transfer leads to whoever it moved funds with, when the chain verified their tag", () => {
  const ts = Date.now()
  const cases: [ActivityItem, Person | undefined][] = [
    [transfer("tagged", ts, "in", { tag: "ada", address: ADA }), { tag: "ada", address: ADA }],
    [transfer("tag only", ts, "out", { tag: "ada" }), { tag: "ada" }],
    [transfer("address only", ts, "out", { address: ADA }), undefined],
    [{ ...DEPOSIT, ts }, undefined],
    [
      {
        id: "paylink",
        ts,
        direction: "out",
        pending: false,
        title: "Paylink",
        amount: "-$5.00",
        kind: "paylink",
        state: "success",
        created: true,
      },
      undefined,
    ],
  ]
  for (const [item, person] of cases) assert.deepEqual(counterpartyOf(item), person, item.id)
})
