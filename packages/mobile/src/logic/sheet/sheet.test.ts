import assert from "node:assert/strict"
import { test } from "node:test"
import { sheetAfter, type SheetChange } from "./sheet.ts"

type Shown = { kind: "send" | "receive" }

const send: Shown = { kind: "send" }
const receive: Shown = { kind: "receive" }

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
] as const) {
  test(name, () => {
    assert.equal(after(...changes), open)
  })
}
