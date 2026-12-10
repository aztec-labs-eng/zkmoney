import assert from "node:assert/strict"
import { test } from "node:test"
import { createDemoEngineClient } from "../../../src/logic/demo/demoEngine.ts"
import type { EnginePayment } from "../../../src/logic/payment/payment.ts"
import { IDLE } from "../../../src/logic/signIn/signIn.ts"
import {
  back,
  backAction,
  barTabs,
  isBarTab,
  landed,
  openingTab,
  stackOf,
  tabOpen,
  type BarTab,
  type Holds,
  type Page,
  type Where,
} from "../../../src/logic/stack/stack.ts"
import { wayIn } from "../../../src/logic/wayIn/wayIn.ts"

const at = (over: Partial<Where>): Where => ({
  bar: "wallet",
  tab: "wallet",
  contactsFrom: "wallet",
  person: false,
  ...over,
})
const FREE: Holds = { sheet: false, signingOut: false }

test("a tab's stack holds the pages opened over its own page, someone's page on top", () => {
  const cases: [string, Where, Page[]][] = [
    ["Wallet", at({}), ["wallet"]],
    ["Activity", at({ tab: "activity" }), ["wallet", "activity"]],
    ["Receive", at({ tab: "request" }), ["wallet", "request"]],
    ["Send", at({ tab: "send" }), ["wallet", "send"]],
    ["Request money", at({ tab: "ask" }), ["wallet", "ask"]],
    ["Add money", at({ tab: "addFunds" }), ["wallet", "addFunds"]],
    ["a deposit address", at({ tab: "deposit" }), ["wallet", "addFunds", "deposit"]],
    ["Settings", at({ tab: "settings" }), ["wallet", "settings"]],
    ["Contacts from Wallet", at({ tab: "contacts" }), ["wallet", "contacts"]],
    [
      "Contacts from Send",
      at({ tab: "contacts", contactsFrom: "send" }),
      ["wallet", "send", "contacts"],
    ],
    [
      "Contacts from Activity",
      at({ tab: "contacts", contactsFrom: "activity" }),
      ["wallet", "activity", "contacts"],
    ],
    ["someone over Wallet", at({ person: true }), ["wallet", "person"]],
    [
      "someone over Activity",
      at({ tab: "activity", person: true }),
      ["wallet", "activity", "person"],
    ],
    [
      "someone over Contacts from Send",
      at({ tab: "contacts", contactsFrom: "send", person: true }),
      ["wallet", "send", "contacts", "person"],
    ],
    ["someone over Request money", at({ tab: "ask", person: true }), ["wallet", "ask", "person"]],
  ]
  for (const [what, where, pages] of cases) assert.deepEqual(stackOf(where), pages, what)
})

test("back leads to the page under the open one, and nowhere from a tab's own page", () => {
  const cases: [string, Where, Where | undefined][] = [
    ["Wallet", at({}), undefined],
    ["Activity", at({ tab: "activity" }), at({})],
    ["Receive", at({ tab: "request" }), at({})],
    ["Send", at({ tab: "send" }), at({})],
    ["Request money", at({ tab: "ask" }), at({})],
    ["Add money", at({ tab: "addFunds" }), at({})],
    ["a deposit address", at({ tab: "deposit" }), at({ tab: "addFunds" })],
    ["Settings", at({ tab: "settings" }), at({})],
    [
      "Contacts from Send",
      at({ tab: "contacts", contactsFrom: "send" }),
      at({ tab: "send", contactsFrom: "send" }),
    ],
    [
      "Contacts from Activity",
      at({ tab: "contacts", contactsFrom: "activity" }),
      at({ tab: "activity", contactsFrom: "activity" }),
    ],
    ["someone over Activity", at({ tab: "activity", person: true }), at({ tab: "activity" })],
    ["someone over Contacts", at({ tab: "contacts", person: true }), at({ tab: "contacts" })],
    ["someone over Request money", at({ tab: "ask", person: true }), at({ tab: "ask" })],
  ]
  for (const [what, where, to] of cases) assert.deepEqual(back(where), to, what)
})

test("going back page by page empties the stack down to its tab's own page", () => {
  let where: Where | undefined = at({ tab: "contacts", contactsFrom: "send", person: true })
  const seen: Page[] = []
  while (where) {
    seen.push(stackOf(where).at(-1)!)
    where = back(where)
  }
  assert.deepEqual(seen, ["person", "contacts", "send", "wallet"])
})

test("back leaves a page only when nothing holds it", () => {
  const send = at({ tab: "send" })
  assert.deepEqual(backAction(send, FREE), { kind: "page", to: at({}) })
  // A tab's own page has nowhere to go: the swipe does nothing and Android's back leaves the app.
  assert.equal(backAction(at({}), FREE), undefined)
})

test("Activity opens over Wallet, so its swipe and Android's back return to Wallet", () => {
  assert.deepEqual(backAction(at({ tab: "activity" }), FREE), { kind: "page", to: at({}) })
  let where: Where | undefined = at({ tab: "activity", person: true })
  const seen: Page[] = []
  while (where) {
    seen.push(stackOf(where).at(-1)!)
    where = back(where)
  }
  assert.deepEqual(seen, ["person", "activity", "wallet"])
})

test("Requests opens over Contacts, so back returns to Contacts, then to the page under it", () => {
  const requests = at({ tab: "requests", contactsFrom: "send" })
  assert.deepEqual(stackOf(requests), ["wallet", "send", "contacts", "requests"])
  assert.deepEqual(stackOf(at({ tab: "requests" })), ["wallet", "contacts", "requests"])
  assert.deepEqual(backAction(requests, FREE), {
    kind: "page",
    to: at({ tab: "contacts", contactsFrom: "send" }),
  })
  let where: Where | undefined = requests
  const seen: Page[] = []
  while (where) {
    seen.push(stackOf(where).at(-1)!)
    where = back(where)
  }
  assert.deepEqual(seen, ["requests", "contacts", "send", "wallet"])
})

test("an open sheet takes back first, including one that cannot be closed", () => {
  for (const where of [at({ tab: "send" }), at({ person: true }), at({})]) {
    assert.equal(backAction(where, { ...FREE, sheet: true }), undefined)
  }
})

test("nothing goes back while the account signs out", () => {
  assert.equal(backAction(at({ person: true }), { ...FREE, signingOut: true }), undefined)
})

test("Accounts is a tab: its stack holds the pages opened from it, and back returns to it", () => {
  const accounts = at({ bar: "accounts", tab: "accounts", contactsFrom: "accounts" })
  const over = (o: Partial<Where>) => ({ ...accounts, ...o })
  const cases: [string, Where, Page[]][] = [
    ["Accounts", accounts, ["accounts"]],
    ["Receive", over({ tab: "request" }), ["accounts", "request"]],
    ["Send", over({ tab: "send" }), ["accounts", "send"]],
    ["Activity, from the search", over({ tab: "activity" }), ["accounts", "activity"]],
    ["Notifications", over({ tab: "notifications" }), ["accounts", "notifications"]],
    ["Contacts from Accounts", over({ tab: "contacts" }), ["accounts", "contacts"]],
    [
      "Contacts from Send",
      over({ tab: "contacts", contactsFrom: "send" }),
      ["accounts", "send", "contacts"],
    ],
    ["someone over Accounts", over({ person: true }), ["accounts", "person"]],
  ]
  for (const [what, where, pages] of cases) assert.deepEqual(stackOf(where), pages, what)
  assert.equal(backAction(accounts, FREE), undefined)
  assert.deepEqual(backAction(over({ tab: "send" }), FREE), { kind: "page", to: accounts })
  let where: Where | undefined = over({ tab: "contacts", contactsFrom: "send", person: true })
  const seen: Page[] = []
  while (where) {
    seen.push(stackOf(where).at(-1)!)
    where = back(where)
  }
  assert.deepEqual(seen, ["person", "contacts", "send", "accounts"])
})

test("only Accounts, Wallet and Savings are the tab bar's: Activity opens over them", () => {
  assert.deepEqual(
    (["accounts", "wallet", "savings", "activity", "send", "settings"] as const).filter(isBarTab),
    ["accounts", "wallet", "savings"],
  )
})

test("the app opens on Accounts, and on Wallet while the way in draws there", () => {
  const now = Date.UTC(2026, 11, 9, 12)
  assert.equal(openingTab(wayIn(undefined, IDLE, now)), "wallet", "a launch before the page posts")
  for (const stage of ["boot", "passkey", "account", "balance"] as const) {
    assert.equal(openingTab({ stage }), "wallet", stage)
  }
  assert.equal(openingTab({ stage: "done" }), "accounts")
  const demo = createDemoEngineClient().getState()
  assert.equal(openingTab(wayIn(demo, IDLE, now)), "accounts", "the demo")
})

test("as the way in ends, Wallet's own page turns to Accounts, and a page or sheet over it stays", () => {
  assert.deepEqual(landed(at({}), FREE), at({ bar: "accounts", tab: "accounts" }))
  const stays: [Where, Holds][] = [
    [at({}), { ...FREE, sheet: true }],
    // A log out's page still shows the account and its balance until it reloads.
    [at({}), { ...FREE, signingOut: true }],
    [at({ person: true }), FREE],
    [at({ tab: "send" }), FREE],
    [at({ tab: "activity" }), FREE],
    [at({ bar: "accounts", tab: "accounts" }), FREE],
    [at({ bar: "accounts", tab: "request" }), FREE],
  ]
  for (const [where, holds] of stays) assert.deepEqual(landed(where, holds), where)
})

test("at the first balance, a payment that has not ended lands on Wallet, and none on Accounts", () => {
  const SEND = { kind: "send", amount: "25.00", tag: "leo", since: 1_000 } as const
  const MOVE = { kind: "moveSavings", amount: "50", move: "in", since: 1_000 } as const
  const pay = (about: object, step: EnginePayment["step"], more: object = {}) =>
    ({ ...about, step, ...more } as EnginePayment)
  const sent = { txHash: "0x0e" }
  const running: [string, EnginePayment][] = [
    ["a send the node has", pay(SEND, "sent", sent)],
    ["a send no block took in five minutes", pay(SEND, "settled", { ...sent, inBlock: false })],
    ["a move that proves", pay(MOVE, "proving")],
    ["a move the node has", pay(MOVE, "sent", sent)],
    ["a withdrawal the node has", pay({ ...SEND, kind: "withdraw" }, "sent", sent)],
    ["a paylink the node has", pay({ ...SEND, kind: "createPaylink" }, "sent", sent)],
  ]
  for (const [name, payment] of running) {
    assert.deepEqual(landed(at({}), FREE, payment), at({}), name)
    assert.equal(openingTab({ stage: "done" }, payment), "wallet", name)
  }
  const ended: [string, EnginePayment | undefined][] = [
    ["no payment", undefined],
    ["a send in a block", pay(SEND, "settled", { ...sent, inBlock: true })],
    ["a move in a block", pay(MOVE, "settled", { ...sent, inBlock: true })],
    [
      "a send that failed",
      pay(SEND, "failed", { during: "proving", failure: { code: "tx.interrupted" } }),
    ],
    ["a paylink's cancel, its own sheet's", pay({ ...SEND, kind: "cancelPaylink" }, "sent", sent)],
  ]
  for (const [name, payment] of ended) {
    assert.deepEqual(landed(at({}), FREE, payment), at({ bar: "accounts", tab: "accounts" }), name)
    assert.equal(openingTab({ stage: "done" }, payment), "accounts", name)
  }
})

test("the bar holds Savings last, only while it shows", () => {
  assert.deepEqual(barTabs(false), ["accounts", "wallet"])
  assert.deepEqual(barTabs(true), ["accounts", "wallet", "savings"])
})

test("Savings is a tab: Add money and a deposit address opened from it go back to it", () => {
  const savings = at({ bar: "savings", tab: "savings", contactsFrom: "savings" })
  const over = (o: Partial<Where>) => ({ ...savings, ...o })
  assert.deepEqual(stackOf(savings), ["savings"])
  assert.deepEqual(stackOf(over({ tab: "deposit" })), ["savings", "addFunds", "deposit"])
  assert.equal(backAction(savings, FREE), undefined)
  let where: Where | undefined = over({ tab: "deposit" })
  const seen: Page[] = []
  while (where) {
    seen.push(stackOf(where).at(-1)!)
    where = back(where)
  }
  assert.deepEqual(seen, ["deposit", "addFunds", "savings"])
  assert.deepEqual(backAction(over({ tab: "activity" }), FREE), { kind: "page", to: savings })
})

test("of the tabs' payment notices, only the one on screen with nothing over it is open", () => {
  const cases: [string, Where, boolean, BarTab | undefined][] = [
    ["Accounts", at({ bar: "accounts", tab: "accounts" }), false, "accounts"],
    ["Wallet", at({}), false, "wallet"],
    ["Savings", at({ bar: "savings", tab: "savings" }), false, "savings"],
    ["a sheet over Accounts", at({ bar: "accounts", tab: "accounts" }), true, undefined],
    ["Activity over Savings", at({ bar: "savings", tab: "activity" }), false, undefined],
    ["someone's page over Wallet", at({ person: true }), false, undefined],
  ]
  for (const [name, where, covered, open] of cases) {
    const opened = barTabs(true).filter((on) => tabOpen(on, where, covered))
    assert.deepEqual(opened, open ? [open] : [], name)
  }
})
