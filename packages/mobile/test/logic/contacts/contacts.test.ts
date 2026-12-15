import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  ActivityItem,
  ChatLine,
  EngineChats,
  EngineContact,
} from "@obsidion/mobile-engine/protocol"
import { fill } from "../../../src/logic/fill/fill.ts"
import type { TagCheck } from "../../../src/logic/pay/pay.ts"
import { copy } from "../../../src/logic/contacts/contacts.copy.ts"
import {
  bubbleFigure,
  bubbleLabel,
  chatLines,
  counterpartyOf,
  filterContacts,
  headWords,
  lookupOf,
  nameIsAddress,
  nonContactAsks,
  personOf,
  recentOf,
  requestParty,
  requestersLine,
  rowWords,
  type Person,
} from "../../../src/logic/contacts/contacts.ts"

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

test("a name that reads as an address is refused, and one that only starts like one is not", () => {
  assert.equal(nameIsAddress("0x12ab"), true)
  assert.equal(nameIsAddress(" 0XAbC "), true)
  assert.equal(nameIsAddress("0xford"), false)
  assert.equal(nameIsAddress("Ada"), false)
  assert.equal(nameIsAddress(""), false)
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
    ["dan", { status: "unknown", tag: "dan", typed: "dan" }, { kind: "not-found", tag: "dan" }],
    [
      "eve",
      { status: "notUpgraded", tag: "eve", typed: "eve" },
      { kind: "not-upgraded", tag: "eve" },
    ],
    ["!!", { status: "invalid" }, { kind: "not-found", tag: "!!" }],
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

test("a request's sheet names its party as the book does, whatever the case of the tag", () => {
  const ada = { tag: "ada", who: { title: "Ada", initial: "Ada" }, canPay: true }
  assert.deepEqual(requestParty(book, { tag: "ada" }), ada)
  assert.deepEqual(requestParty(book, { tag: "Ada" }), ada)
  assert.deepEqual(requestParty(book, { tag: "cleo" }), {
    tag: "cleo",
    who: { title: "@cleo", initial: "cleo" },
    canPay: false,
  })
  assert.equal(requestParty(book, { tag: "cleo", address: "0xc1" }).canPay, true)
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

test("a request leads to the contact it was sent to, and a request link to nobody", () => {
  const request = (id: string, link: boolean, counterparty?: Person): ActivityItem => ({
    id,
    ts: Date.now(),
    direction: "in",
    pending: true,
    title: link ? "Request link" : "@ada",
    amount: "+$5.00",
    kind: "request",
    paid: false,
    link,
    ...(counterparty && { counterparty }),
  })
  assert.deepEqual(counterpartyOf(request("sent", false, { tag: "ada", address: ADA })), {
    tag: "ada",
    address: ADA,
  })
  assert.equal(counterpartyOf(request("link", true)), undefined)
})

test("a wallet page's bubbles show the way each payment's money moves the balance", () => {
  const ts = Date.now()
  const withdrawal = (id: string, at: number, state: "success" | "failed") =>
    ({
      id,
      ts: at,
      direction: "out",
      pending: false,
      title: "My wallet",
      amount: "-$30.00",
      kind: "withdrawal",
      state,
      address: `0x${"ab".repeat(20)}`,
    } as const)
  const lines = chatLines(
    [
      withdrawal("sent", ts, "success"),
      { ...DEPOSIT, ts: ts + 1 },
      withdrawal("failed", ts + 2, "failed"),
    ],
    ts,
  )
  assert.deepEqual(
    lines.map(({ amount }) => amount),
    ["-$30.00", "+$5", "-$30.00"],
  )
})

test("a contact's bubble shows the way its money moves the balance, requests included", () => {
  const line = (fields: Partial<ChatLine>): ChatLine => ({
    id: "line",
    day: "03 February",
    time: "11:15",
    amount: "$25.00",
    side: "right",
    label: "Sent",
    icon: "forward",
    error: false,
    struck: false,
    tick: "mined",
    settled: false,
    ...fields,
  })
  const request = { id: "r", incoming: true, amount: "25", reminded: false }
  const cases: [what: string, line: ChatLine, shown: string][] = [
    ["the account's transfer takes from it", line({ amount: "-$25.00" }), "-$25.00"],
    ["the contact's transfer adds to it", line({ amount: "+$25.00", side: "left" }), "+$25.00"],
    ["a failed transfer keeps its sign", line({ amount: "-$25.00", struck: true }), "-$25.00"],
    ["the contact's open request asks for money out", line({ side: "left", request }), "-$25.00"],
    [
      "the account's open request asks for money in",
      line({ request: { ...request, incoming: false } }),
      "+$25.00",
    ],
    ["a declined request is the account's", line({ side: "left", struck: true }), "+$25.00"],
    ["a paid request is one the account paid", line({ side: "left", settled: true }), "-$25.00"],
  ]
  for (const [what, item, shown] of cases) assert.equal(bubbleFigure(item), shown, what)
})

const bubble = (id: string, request?: ChatLine["request"]): ChatLine => ({
  id,
  day: "Today",
  time: "13:05",
  amount: "$12.00",
  side: "left",
  label: "You owe",
  icon: "reply",
  error: false,
  struck: false,
  tick: "none",
  settled: false,
  ...(request && { request }),
})
const asked = (id: string): ChatLine["request"] => ({
  id,
  incoming: true,
  amount: "12",
  reminded: false,
})

test("a stranger's request lists from their chat, in the page's order, once their chat shows it", () => {
  const chats: EngineChats = {
    byTag: {
      cleo: [bubble("paid"), bubble("line-1", asked("req-1"))],
      dan: [bubble("line-2", asked("req-2"))],
    },
    nonContact: [
      { id: "req-2", tag: "Dan" },
      { id: "req-1", tag: "cleo" },
      { id: "req-3", tag: "cleo" },
      { id: "req-4", tag: "eve" },
    ],
    complete: true,
  }
  assert.deepEqual(
    nonContactAsks(chats).map(({ tag, line, request }) => [tag, line.id, request.id]),
    [
      ["Dan", "line-2", "req-2"],
      ["cleo", "line-1", "req-1"],
    ],
  )
  assert.deepEqual(nonContactAsks(undefined), [])
})

test("an open request someone sent reads Requested, and every other bubble keeps the page's words", () => {
  assert.equal(bubbleLabel(bubble("line-1", asked("req-1"))), "Requested")
  assert.equal(bubbleLabel(bubble("line-2", { ...asked("req-2")!, incoming: false })), "You owe")
  assert.equal(bubbleLabel(bubble("paid")), "You owe")
})

test("the requesters' line names two senders once each, then counts the rest", () => {
  const handle = (tag: string) => fill(copy.handle, { tag })
  assert.equal(
    requestersLine([{ tag: "cleo" }, { tag: "cleo" }]),
    fill(copy.requesters.one, { first: handle("cleo") }),
  )
  assert.equal(
    requestersLine([{ tag: "cleo" }, { tag: "dan" }, { tag: "cleo" }]),
    fill(copy.requesters.two, { first: handle("cleo"), second: handle("dan") }),
  )
  assert.equal(
    requestersLine([{ tag: "cleo" }, { tag: "dan" }, { tag: "eve" }, { tag: "finn" }]),
    fill(copy.requesters.more, { first: handle("cleo"), second: handle("dan"), more: "2" }),
  )
})
