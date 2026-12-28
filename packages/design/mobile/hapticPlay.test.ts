import assert from "node:assert/strict"
import { test } from "node:test"
import { hapticPlay, onceEach, type Haptic } from "./hapticPlay.ts"

const HAPTICS: Haptic[] = [
  "success",
  "failure",
  "caught",
  "held",
  "crossed",
  "toggleOn",
  "toggleOff",
]

test("iOS plays UIKit's generators, and leaves a switch to UISwitch", () => {
  assert.deepEqual(
    HAPTICS.map((haptic) => hapticPlay(haptic, "ios", "18.4")),
    [
      { notification: "Success" },
      { notification: "Error" },
      { impact: "Medium" },
      { impact: "Medium" },
      { selection: true },
      undefined,
      undefined,
    ],
  )
})

test("Android plays its constants from Android 14, and only the long press before 11", () => {
  const on = (version: number) => HAPTICS.map((haptic) => hapticPlay(haptic, "android", version))
  assert.deepEqual(on(34), [
    { android: "Confirm" },
    { android: "Reject" },
    { android: "Confirm" },
    { android: "Long_Press" },
    { android: "Segment_Tick" },
    { android: "Toggle_On" },
    { android: "Toggle_Off" },
  ])
  assert.deepEqual(on(33), [
    { android: "Confirm" },
    { android: "Reject" },
    { android: "Confirm" },
    { android: "Long_Press" },
    undefined,
    undefined,
    undefined,
  ])
  assert.deepEqual(on(30), on(33))
  assert.deepEqual(on(29), [
    undefined,
    undefined,
    undefined,
    { android: "Long_Press" },
    undefined,
    undefined,
    undefined,
  ])
  assert.deepEqual(on(28), on(29))
})

test("another platform plays nothing", () => {
  assert.deepEqual(
    HAPTICS.map((haptic) => hapticPlay(haptic, "web", 0)),
    HAPTICS.map(() => undefined),
  )
})

test("a Store's haptic plays once for each new key, and not for the one it starts at", () => {
  const plays = onceEach("sent:a")
  assert.equal(plays("sent:a"), false)
  assert.equal(plays(undefined), false)
  assert.equal(plays("sent:a"), false)
  assert.equal(plays("sent:b"), true)
  assert.equal(plays("sent:b"), false)
  assert.equal(plays("failed:c"), true)
  const fresh = onceEach(undefined)
  assert.equal(fresh(undefined), false)
  assert.equal(fresh("sent:a"), true)
})
