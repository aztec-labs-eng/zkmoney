import assert from "node:assert/strict"
import { test } from "node:test"
import { followShowingWork } from "../../../src/logic/payment/showingWork.ts"

function phone(shown: boolean) {
  const state = { shown, changed: 0, fronts: new Set<(state: string) => void>() }
  const native = {
    canShowWork: () => state.shown,
    changeShowingWork: () => void state.changed++,
  }
  const front = {
    addEventListener(_: "change", listener: (state: string) => void) {
      state.fronts.add(listener)
      return { remove: () => void state.fronts.delete(listener) }
    },
  }
  const tell = (next: string) => {
    for (const listener of state.fronts) listener(next)
  }
  return { state, native, front, tell }
}

test("the switch shows the phone's setting as the app comes back to the front", () => {
  const { state, native, front, tell } = phone(false)
  const showing = followShowingWork(native, front)
  assert.ok(showing)
  assert.equal(showing.get(), false)
  let heard = 0
  const stop = showing.subscribe(() => heard++)
  state.shown = true
  tell("background")
  assert.equal(showing.get(), false)
  tell("active")
  assert.equal(showing.get(), true)
  tell("active")
  assert.equal(heard, 1)
  stop()
  assert.equal(state.fronts.size, 0)
})

test("the switch reads the phone again when Settings opens", () => {
  const { state, native, front } = phone(true)
  const showing = followShowingWork(native, front)
  assert.ok(showing)
  state.shown = false
  showing.subscribe(() => {})
  assert.equal(showing.get(), false)
})

test("changing the switch leaves the answer to the phone", () => {
  const { state, native, front } = phone(false)
  const showing = followShowingWork(native, front)
  assert.ok(showing)
  showing.change()
  assert.equal(state.changed, 1)
  assert.equal(showing.get(), false)
})

test("the switch asks the phone nothing until something reads it", () => {
  const { state, front } = phone(true)
  let reads = 0
  const native = { canShowWork: () => (reads++, state.shown), changeShowingWork: () => {} }
  const showing = followShowingWork(native, front)
  assert.ok(showing)
  assert.equal(reads, 0)
  assert.equal(showing.get(), true)
  assert.equal(reads, 1)
})

test("the switch shows the person's answer once the phone has it", async () => {
  const { state, front } = phone(false)
  const native = {
    canShowWork: () => state.shown,
    changeShowingWork: async () => void (state.shown = true),
  }
  const showing = followShowingWork(native, front)
  assert.ok(showing)
  let heard = 0
  showing.subscribe(() => heard++)
  showing.change()
  await new Promise(setImmediate)
  assert.equal(showing.get(), true)
  assert.equal(heard, 1)
})

test("a phone whose native module can't show a payment while away has no switch", () => {
  const { front } = phone(true)
  assert.equal(followShowingWork({}, front), undefined)
})
