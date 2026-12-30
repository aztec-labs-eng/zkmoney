import assert from "node:assert/strict"
import { test } from "node:test"
import {
  BAR_TABS,
  back,
  backAction,
  isBarTab,
  stackOf,
  tabOpen,
  type BarTab,
  type Holds,
  type Page,
  type Where,
} from "../../../src/logic/stack/stack.ts"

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
    [
      "an Invest deposit from Invest",
      at({ bar: "invest", tab: "investDeposit" }),
      ["invest", "investDeposit"],
    ],
    [
      "an Invest deposit from Add money",
      at({ tab: "investDeposit", investFrom: "addFunds" }),
      ["wallet", "addFunds", "investDeposit"],
    ],
    [
      "an Invest deposit from an asset's page",
      at({ bar: "invest", tab: "investDeposit", investFrom: "investAsset" }),
      ["invest", "investAsset", "investDeposit"],
    ],
    [
      "Add money, back from an Invest deposit over it",
      at({ tab: "addFunds", investFrom: "addFunds" }),
      ["wallet", "addFunds"],
    ],
    ["Split a bill", at({ tab: "split" }), ["wallet", "split"]],
    ["the open paylinks from Wallet", at({ tab: "openPaylinks" }), ["wallet", "openPaylinks"]],
    [
      "the open requests from Activity",
      at({ tab: "openRequests", listFrom: "activity" }),
      ["wallet", "activity", "openRequests"],
    ],
    [
      "a split's page",
      at({ tab: "splitPage", listFrom: "activity" }),
      ["wallet", "activity", "openRequests", "splitPage"],
    ],
    ["Settings", at({ tab: "settings" }), ["wallet", "settings"]],
    ["Account protection", at({ tab: "protection" }), ["wallet", "settings", "protection"]],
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
    [
      "an Invest deposit from Invest",
      at({ bar: "invest", tab: "investDeposit" }),
      at({ bar: "invest", tab: "invest" }),
    ],
    [
      "an Invest deposit from Add money",
      at({ tab: "investDeposit", investFrom: "addFunds" }),
      at({ tab: "addFunds", investFrom: "addFunds" }),
    ],
    [
      "an Invest deposit from an asset's page",
      at({ bar: "invest", tab: "investDeposit", investFrom: "investAsset" }),
      at({ bar: "invest", tab: "investAsset", investFrom: "investAsset" }),
    ],
    [
      "an asset's page",
      at({ bar: "invest", tab: "investAsset" }),
      at({ bar: "invest", tab: "invest" }),
    ],
    ["the open paylinks from Wallet", at({ tab: "openPaylinks" }), at({})],
    [
      "the open paylinks from Activity",
      at({ tab: "openPaylinks", listFrom: "activity" }),
      at({ tab: "activity", listFrom: "activity" }),
    ],
    ["a split's page", at({ tab: "splitPage" }), at({ tab: "openRequests" })],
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

test("Requests from outside the contacts opens over the open requests when they led to it", () => {
  const requests = at({
    tab: "requests",
    requestsFrom: "openRequests",
    listFrom: "activity",
    contactsFrom: "send",
  })
  assert.deepEqual(stackOf(requests), ["wallet", "activity", "openRequests", "requests"])
  assert.equal(back(requests)?.tab, "openRequests")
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

test("only Accounts, Wallet, Savings and Invest are the tab bar's: Activity opens over them", () => {
  assert.deepEqual(
    (["accounts", "wallet", "savings", "invest", "activity", "send", "settings"] as const).filter(
      isBarTab,
    ),
    ["accounts", "wallet", "savings", "invest"],
  )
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
    const opened = BAR_TABS.filter((on) => tabOpen(on, where, covered))
    assert.deepEqual(opened, open ? [open] : [], name)
  }
})
