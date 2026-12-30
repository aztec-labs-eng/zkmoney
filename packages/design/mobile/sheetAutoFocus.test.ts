import assert from "node:assert/strict"
import { test } from "node:test"
import { deferSheetAutoFocus, startSheetAutoFocus } from "./sheetAutoFocus.ts"

/** Runs the single pending timer or animation frame that `startSheetAutoFocus` holds. */
function makeHost(overrides: { focusSucceeds?: boolean } = {}) {
  let focused = false
  let pending: (() => void) | undefined
  const state = { otherFocused: false, keyboardVisible: false }
  const log: string[] = []
  const queue = (fn: () => void) => {
    pending = fn
    return () => {
      if (pending === fn) pending = undefined
    }
  }
  const controller = startSheetAutoFocus({
    focus() {
      log.push("focus")
      if (overrides.focusSucceeds ?? true) focused = true
    },
    blur() {
      log.push("blur")
      focused = false
    },
    isFocused: () => focused,
    otherFocused: () => state.otherFocused,
    keyboardVisible: () => state.keyboardVisible,
    schedule: queue,
    nextFrame: queue,
  })
  const step = () => {
    const fn = pending
    pending = undefined
    fn?.()
  }
  return { controller, log, state, step, hasPending: () => pending !== undefined }
}

test("only an editable auto-focused field inside an Android sheet defers autoFocus", () => {
  assert.equal(deferSheetAutoFocus("android", true, true, undefined), true)
  assert.equal(deferSheetAutoFocus("android", true, true, false), false)
  assert.equal(deferSheetAutoFocus("android", true, false, true), false)
  assert.equal(deferSheetAutoFocus("android", false, true, true), false)
  assert.equal(deferSheetAutoFocus("ios", true, true, true), false)
})

test("focuses once and stops when the keyboard opens", () => {
  const h = makeHost()
  h.controller.onKeyboardShow()
  h.step()
  assert.deepEqual(h.log, ["focus"])
  h.controller.onFocus()
  h.controller.onKeyboardShow()
  assert.equal(h.hasPending(), false)
})

test("retries once via blur and next-frame focus, suppressing the synthetic blur", () => {
  const h = makeHost()
  h.step()
  h.controller.onFocus()
  h.step()
  assert.deepEqual(h.log, ["focus", "blur"])
  // A late keyboard event between blur and refocus must not leave the field blurred.
  h.state.keyboardVisible = true
  h.controller.onKeyboardShow()
  h.step()
  assert.deepEqual(h.log, ["focus", "blur", "focus"])
  assert.equal(h.controller.onBlur(), false)
  h.controller.onFocus()
  assert.equal(h.controller.onBlur(), true)
  assert.equal(h.hasPending(), false)
})

test("retries with focus directly when the first attempt did not keep focus", () => {
  const h = makeHost({ focusSucceeds: false })
  h.step()
  h.step()
  assert.deepEqual(h.log, ["focus", "focus"])
  assert.equal(h.hasPending(), false)
})

test("stops without stealing focus when the user acts or the sheet closes", () => {
  for (const act of [
    (h: ReturnType<typeof makeHost>) => h.controller.onFocus(),
    (h: ReturnType<typeof makeHost>) => (h.state.otherFocused = true),
    (h: ReturnType<typeof makeHost>) => h.controller.onTyped(),
    (h: ReturnType<typeof makeHost>) => h.controller.stop(),
  ]) {
    const h = makeHost()
    act(h)
    h.step()
    assert.deepEqual(h.log, [])
  }

  for (const act of [
    (h: ReturnType<typeof makeHost>) => h.controller.onTyped(),
    (h: ReturnType<typeof makeHost>) => assert.equal(h.controller.onBlur(), true),
    (h: ReturnType<typeof makeHost>) => (h.state.otherFocused = true),
    (h: ReturnType<typeof makeHost>) => (h.state.keyboardVisible = true),
    (h: ReturnType<typeof makeHost>) => h.controller.stop(),
  ]) {
    const h = makeHost()
    h.step()
    h.controller.onFocus()
    act(h)
    h.step()
    assert.deepEqual(h.log, ["focus"])
  }

  // Aborting between retry blur and refocus lets the blur clear the focus rim.
  const h = makeHost()
  h.step()
  h.step()
  h.state.otherFocused = true
  h.step()
  assert.deepEqual(h.log, ["focus", "blur"])
  assert.equal(h.controller.onBlur(), true)
})
