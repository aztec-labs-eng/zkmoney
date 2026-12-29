import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineKeyAdd } from "@obsidion/mobile-engine/protocol"
import {
  addHolds,
  addedKey,
  attempting,
  chargedLine,
  closeAction,
  holdLines,
  inlineLine,
  resumedAdd,
  trackerRows,
  type TrackerCopy,
} from "../../../src/logic/keyAdd/keyAdd.ts"

type Tracker = Extract<EngineKeyAdd, { screen: "tracker" }>
type Failed = Extract<EngineKeyAdd, { screen: "failed" }>

const COPY: TrackerCopy = {
  saved: "saved",
  savedLine: "on a key",
  rows: {
    approve: { next: "pay", done: "paid" },
    wait: { next: "wait", now: "waiting", done: "confirmed" },
    move: { next: "move", now: "moving" },
  },
  left: "{minutes} min left",
  delayed: "delayed",
  automatic: "automatic",
}

const tracker = (fields: Partial<Tracker>): Tracker => ({
  screen: "tracker",
  step: 2,
  busy: false,
  checking: false,
  canCancel: false,
  ...fields,
})

const failed = (step: string, fields: Partial<Failed> = {}): Failed => ({
  screen: "failed",
  failure: { kind: "declined", step, charged: false },
  sheet: "closed",
  canCancel: step !== "add",
  busy: false,
  ...fields,
})

const view = (rows: ReturnType<typeof trackerRows>) =>
  rows.map(({ state, title, line }) => `${state} ${title}${line ? ` (${line})` : ""}`)

for (const [name, add, expected] of [
  [
    "asks for the approval and pay",
    tracker({ step: 2, ask: "approve" }),
    ["done saved (on a key)", "now pay", "next wait", "next move"],
  ],
  [
    "shows what the pay costs while it asks for it",
    tracker({ step: 2, ask: "fund", due: { atomic: "48", decimals: 2 } }),
    ["done saved (on a key)", "now pay (-$0.48)", "next wait", "next move"],
  ],
  [
    "waits for the network, with the fee paid and the time left in whole minutes",
    tracker({ step: 3, paid: { atomic: "48", decimals: 2 }, left: 61 }),
    ["done saved (on a key)", "done paid (-$0.48)", "now waiting (2 min left)", "next move"],
  ],
  [
    "says a late wait is delayed, and a move the pay approved runs on its own",
    tracker({ step: 3, left: 30, delay: "late", automatic: true }),
    ["done saved (on a key)", "done paid", "now waiting (delayed)", "next move (automatic)"],
  ],
  [
    "moves the money once confirmed",
    tracker({ step: 4, ask: "move" }),
    ["done saved (on a key)", "done paid", "done confirmed", "now moving"],
  ],
] as const) {
  test(`the tracker ${name}`, () => {
    assert.deepEqual(view(trackerRows(add, COPY)), expected)
  })
}

test("the balance hold names what the add needs, rounded up, and what the account has", () => {
  const holds = holdLines(
    [
      { kind: "synced" },
      {
        kind: "balance",
        need: { atomic: "1234567", decimals: 6 },
        have: { atomic: "999999", decimals: 6 },
      },
    ],
    {
      synced: { label: "sync", detail: "wait" },
      balance: { label: "Have {need}", detail: "You have {have}" },
    } as Parameters<typeof holdLines>[1],
  )
  assert.deepEqual(holds, [
    { label: "sync", detail: "wait" },
    { label: "Have $1.24", detail: "You have $0.99" },
  ])
})

for (const [name, add, expected] of [
  [
    "the account's keys",
    { screen: "keys", count: 1, phoneKey: true, checking: false, busy: false },
    false,
  ],
  ["the cost", { screen: "intro", seconds: 60, links: 0, busy: false }, false],
  ["a key that failed before the attempt was saved", failed("add"), false],
  ["a step that failed once saved", failed("approve"), true],
  ["the tracker", tracker({}), true],
  ["the end", { screen: "done" }, true],
] as const) {
  test(`an add on ${name} ${expected ? "is" : "isn't"} under way`, () => {
    assert.equal(attempting(add as EngineKeyAdd), expected)
  })
}

test("the add's key is the one its saved attempt names, else the one picked", () => {
  assert.equal(addedKey("backupPasskey", tracker({ key: "phoneKey" })), "phoneKey")
  assert.equal(addedKey(undefined, { screen: "done", key: "backupPasskey" }), "backupPasskey")
  assert.equal(addedKey("phoneKey", tracker({})), "phoneKey")
  assert.equal(addedKey(undefined, tracker({})), undefined)
})

for (const [name, add, attempted, expected] of [
  ["an ended add", { screen: "done" }, true, "finish"],
  ["money back", { screen: "recovery", state: "recovered" }, true, "finish"],
  ["money still held", { screen: "recovery", state: "held" }, true, undefined],
  ["the tracker", tracker({}), true, undefined],
  ["a key that failed before the attempt was saved", failed("add"), false, "leave"],
  ["a step that failed once saved", failed("approve"), true, "dismiss"],
  ["the cost", { screen: "intro", seconds: 60, links: 0, busy: false }, false, "leave"],
  ["what holds the add", { screen: "held", holds: [] }, false, "leave"],
  ["a read before any attempt", { screen: "loading" }, false, "leave"],
  ["a read over a saved attempt", { screen: "loading" }, true, undefined],
  ["an unreadable attempt", { screen: "unreadable", read: "records" }, true, undefined],
] as const) {
  test(`closing the sheet on ${name} sends ${expected ?? "nothing"}`, () => {
    assert.equal(closeAction(add as EngineKeyAdd, attempted), expected)
  })
}

const CHARGED = { yes: "charged", no: "nothing", unmoved: "unmoved" }

test("a failure says what it did to the money only where money could have moved", () => {
  const line = (step: string, charged = false) =>
    chargedLine({ kind: "unknown", step, charged }, CHARGED)
  assert.equal(line("add"), undefined)
  assert.equal(line("approve"), undefined)
  assert.equal(line("fund"), "nothing")
  assert.equal(line("fund", true), "charged")
  assert.equal(line("move", true), "unmoved")
})

test("the tracker words a failed step by its kind, then what it did to the money", () => {
  const copy = {
    "declined": "closed",
    "savings-moving": "savings",
    "savings-unread": "unread",
    "funding-open": "on its way",
    "not-cancellable": "can't stop",
    "other": "other",
    "charged": CHARGED,
  }
  const line = (kind: string, step: string) => inlineLine({ kind, step, charged: false }, copy)
  assert.equal(line("declined", "approve"), "closed")
  assert.equal(line("savings-moving", "move"), "savings unmoved")
  assert.equal(line("unknown", "fund"), "other nothing")
})

test("the add's sheet opens again on the account whose balance a key's add moves, once", () => {
  const moving = { address: "0x0b", moving: true as const }
  assert.equal(resumedAdd(moving, undefined), "0x0b")
  assert.equal(resumedAdd(moving, "0x0a"), "0x0b")
  assert.equal(resumedAdd(moving, "0x0b"), undefined)
  assert.equal(resumedAdd({ address: "0x0b" }, undefined), undefined)
  assert.equal(resumedAdd(undefined, undefined), undefined)
})

test("a key's add holds the way in to other accounts, and Remove of any", () => {
  assert.equal(addHolds("ada", "bob"), "ada")
  assert.equal(addHolds("ada"), "ada")
  assert.equal(addHolds("ada", "ada"), undefined)
  assert.equal(addHolds(undefined, "bob"), undefined)
  assert.equal(addHolds(undefined), undefined)
})
