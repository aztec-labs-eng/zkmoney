import assert from "node:assert/strict"
import { test } from "node:test"
import { NO_SHEET, settle, view, type PresenceState, type ShownSheet } from "./sheetPresence.ts"

/** A sheet element as a page renders it: a new object on every render. */
const sheet = (type: string, key: string | null = null): ShownSheet => ({ type, key })

/** Plays the page's renders and the sheet's events the way `Sheet.Presence` sees them. */
function presence() {
  let state: PresenceState<ShownSheet> = NO_SHEET
  let next: ShownSheet | undefined
  const render = (element?: ShownSheet) => {
    next = element
    for (let settled = settle(state, next); settled !== state; settled = settle(state, next)) {
      state = settled
    }
    return { ...view(state, next), round: state.round }
  }
  return {
    render,
    mount: () => {
      state = { ...state, mounted: state.mounted + 1 }
    },
    unmount: () => {
      state = { ...state, mounted: state.mounted - 1 }
    },
    dismiss: () => {
      state = { ...state, gone: true }
      return render(next)
    },
  }
}

test("a sheet the page opens is presented, and follows the page's updates", () => {
  const p = presence()
  const first = sheet("TxDetail")
  assert.deepEqual(p.render(first), { element: first, presented: true, round: 0 })
  p.mount()
  const updated = sheet("TxDetail")
  assert.deepEqual(p.render(updated), { element: updated, presented: true, round: 0 })
})

test("a swipe reported as closed and then dismissed frees the next sheet once both arrive", () => {
  const p = presence()
  const old = sheet("TxDetail")
  p.render(old)
  p.mount()
  assert.deepEqual(p.render(undefined), { element: old, presented: false, round: 0 })
  const freed = p.dismiss()
  assert.equal(freed.element, undefined)
  assert.equal(freed.round, 1)
  p.unmount()
  const reopened = sheet("TxDetail")
  assert.deepEqual(p.render(reopened), { element: reopened, presented: true, round: 1 })
})

test("a swipe reported as dismissed and then closed, as on a phone, frees the next sheet too", () => {
  const p = presence()
  const old = sheet("TxDetail")
  p.render(old)
  p.mount()
  assert.deepEqual(p.dismiss(), { element: old, presented: false, round: 0 })
  const freed = p.render(undefined)
  assert.equal(freed.element, undefined)
  assert.equal(freed.round, 1)
  p.unmount()
  const reopened = sheet("TxDetail")
  assert.deepEqual(p.render(reopened), { element: reopened, presented: true, round: 1 })
})

test("a sheet like the one sliding away waits for it, then rises as a sheet of its own", () => {
  const p = presence()
  const old = sheet("TxDetail")
  p.render(old)
  p.mount()
  p.render(undefined)
  const reopened = sheet("TxDetail")
  assert.deepEqual(p.render(reopened), { element: old, presented: false, round: 0 })
  assert.deepEqual(p.dismiss(), { element: reopened, presented: true, round: 1 })
})

test("a swap to another sheet keeps the old one until iOS has dismissed it", () => {
  const p = presence()
  const pay = sheet("PaySheet")
  p.render(pay)
  p.mount()
  const info = sheet("PaylinkInfoSheet")
  assert.deepEqual(p.render(info), { element: pay, presented: false, round: 0 })
  assert.deepEqual(p.render(sheet("PaylinkInfoSheet")).element, pay)
  assert.deepEqual(p.dismiss(), { element: info, presented: true, round: 1 })
})

test("a sheet of another key is another sheet", () => {
  const p = presence()
  const first = sheet("Contact", "a")
  p.render(first)
  p.mount()
  assert.deepEqual(p.render(sheet("Contact", "b")), { element: first, presented: false, round: 0 })
})

test("an element that mounts no Sheet holds nothing back", () => {
  const p = presence()
  p.render(sheet("Nothing"))
  const next = sheet("TxDetail")
  assert.deepEqual(p.render(next), { element: next, presented: true, round: 1 })
})

test("settling twice changes nothing more", () => {
  const next = sheet("TxDetail")
  const once = settle(NO_SHEET, next)
  assert.equal(settle(once, next), once)
  const closing = settle({ ...once, mounted: 1 }, undefined)
  assert.equal(settle(closing, undefined), closing)
})
