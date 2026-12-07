import {
  NO_SHEET,
  settle,
  view,
  type PresenceState,
} from "../../../../design/mobile/sheetPresence.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  NO_PAGE_SHEET,
  sheetAfter,
  type PageSheets,
  type SheetChange,
} from "../../../src/logic/sheet/sheet.ts"

type Shown = { kind: "send" | "receive" }

const send: Shown = { kind: "send" }
const receive: Shown = { kind: "receive" }

const after = (...changes: SheetChange<Shown>[]) =>
  changes.reduce<PageSheets<Shown>>(sheetAfter, NO_PAGE_SHEET).sheet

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

/** The element Root shows for the open sheet: its kind's sheet, under its count, closing itself. */
type Element = { type: string; key: string; close: Shown }

const shown = ({ sheet, opens }: PageSheets<Shown>): Element | undefined =>
  sheet && { type: sheet.kind, key: String(opens), close: sheet }

test("Send, reopened while iOS slides the closed Send off, stays open once that one has gone", () => {
  let sheets = sheetAfter(NO_PAGE_SHEET, { open: send })
  let presence: PresenceState<Element> = { ...settle(NO_SHEET, shown(sheets)), mounted: 1 }
  // A tap on the dimmed page slides Send off, and Send opens again before iOS reports it gone.
  const again: Shown = { kind: "send" }
  sheets = sheetAfter(sheets, { open: again })
  presence = settle(presence, shown(sheets))
  // The closed Send stays on screen until it has gone, and its late close is its own.
  assert.equal(view(presence, shown(sheets)).element?.close, send, "the new Send took its place")
  sheets = sheetAfter(sheets, { close: send })
  presence = settle({ ...presence, gone: true }, shown(sheets))
  assert.equal(sheets.sheet, again)
  assert.deepEqual(view(presence, shown(sheets)), { element: shown(sheets), presented: true })
})
