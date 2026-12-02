import assert from "node:assert/strict"
import { test } from "node:test"
import { sheetAfter, type SheetChange } from "./sheet.ts"

type Shown = { kind: "send" | "receive" | "addFunds" }

const send: Shown = { kind: "send" }
const receive: Shown = { kind: "receive" }
const addFunds: Shown = { kind: "addFunds" }
/** Send again, opened while the first one slid away: a sheet of its own. */
const sendAgain: Shown = { kind: "send" }

const after = (...changes: SheetChange<Shown>[]) =>
  changes.reduce<Shown | undefined>(sheetAfter, undefined)

for (const [name, changes, open] of [
  [
    "Receive, opened before iOS reported Send swiped away, closes to nothing",
    [{ open: send }, { open: receive }, { close: receive }],
    undefined,
  ],
  [
    "Send's close, coming after Receive opened, leaves Receive open",
    [{ open: send }, { open: receive }, { close: send }],
    receive,
  ],
  [
    "Send reopened as the first one slid away outlives the first one's close",
    [{ open: send }, { open: sendAgain }, { close: send }],
    sendAgain,
  ],
  [
    "Add money, opened in Receive's place, outlives Receive's close",
    [{ open: receive }, { open: addFunds }, { close: receive }],
    addFunds,
  ],
  ["a sheet's own close closes it", [{ open: send }, { close: send }], undefined],
] as const) {
  test(name, () => {
    assert.equal(after(...changes), open)
  })
}
