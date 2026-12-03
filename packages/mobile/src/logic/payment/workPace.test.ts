import assert from "node:assert/strict"
import { test } from "node:test"
import type { LiveNotificationCopy } from "./liveNotificationCopy.ts"
import {
  createWorkPace,
  followWorkPace,
  LONGEST_S,
  progressOf,
  seed,
  type WorkPaceNative,
} from "./workPace.ts"

function native(): WorkPaceNative & { kept: string | null } {
  const store = {
    kept: null as string | null,
    workPace: () => store.kept,
    setWorkPace: (json: string) => {
      store.kept = json
    },
  }
  return store
}

function front() {
  let listener = (_: string) => {}
  return {
    addEventListener: (_: "change", heard: (state: string) => void) => {
      listener = heard
      return { remove: () => {} }
    },
    set: (state: string) => listener(state),
  }
}

const words = (done: number, extra: Partial<LiveNotificationCopy> = {}): LiveNotificationCopy => ({
  title: "Sending $25.00 to @leo",
  subtitle: "Proving privately…",
  kind: "send",
  done,
  total: 2,
  stalled: "Open zk.money to finish",
  ...extra,
})

test("a phone with no past starts from the seeds, where proving takes longer away", () => {
  const [proving, sending] = createWorkPace(native()).estimate("send", 2)
  assert.deepEqual([proving, sending], [seed("send", 0, 2), seed("send", 1, 2)])
  assert.ok(proving.away > proving.front && sending.front < proving.front)
})

test("repeated times bring a step to what it takes on this phone, and one odd time moves it less than halfway", () => {
  const pace = createWorkPace(native())
  for (let i = 0; i < 15; i++) pace.record("send", 0, 2, 9, false, 8)
  assert.ok(Math.abs(pace.estimate("send", 2)[0].front - 9) < 0.1)
  pace.record("send", 0, 2, 109, false, 8)
  assert.ok(pace.estimate("send", 2)[0].front < 59)
})

test("each kind, and the app in front or away, learn apart", () => {
  const pace = createWorkPace(native())
  pace.record("send", 0, 2, 9, false, 8)
  assert.deepEqual(pace.estimate("withdraw", 2), createWorkPace(native()).estimate("withdraw", 2))
  assert.equal(pace.estimate("send", 2)[0].away, seed("send", 0, 2).away)
})

test("a step that moved between front and away, or waited on a suspended page, teaches only its proof steps", () => {
  const pace = createWorkPace(native())
  pace.record("send", 0, 2, 50, undefined, 9)
  pace.record("send", 0, 2, LONGEST_S + 1, true, 9)
  const [proving] = pace.estimate("send", 2)
  assert.deepEqual(proving, { ...seed("send", 0, 2), parts: 9 })
})

test("the pace the phone learned is there at the next launch, and an unreadable one starts again", () => {
  const kept = native()
  createWorkPace(kept).record("send", 0, 2, 9, false, 8)
  assert.notEqual(createWorkPace(kept).estimate("send", 2)[0].front, seed("send", 0, 2).front)
  kept.kept = "not json"
  assert.deepEqual(
    createWorkPace(kept).estimate("send", 2),
    createWorkPace(native()).estimate("send", 2),
  )
})

test("the payment's steps are timed from its words, where the app was, and its proof steps", () => {
  let now = 0
  const pace = createWorkPace(native())
  const app = front()
  const timing = followWorkPace(pace, app, () => now)
  timing.saw(words(0))
  now = 5_000
  timing.saw(words(0, { subtitle: "Still proving" }))
  for (let i = 0; i < 8; i++) timing.provedPart()
  now = 10_000
  timing.saw(words(1))
  app.set("background")
  now = 10_500
  timing.saw(words(1))
  timing.saw(words(2, { outcome: "sent", subtitle: "Sent" }))
  const [proving, sending] = pace.estimate("send", 2)
  const fresh = createWorkPace(native()).estimate("send", 2)
  assert.ok(proving.front < fresh[0].front, "a 5 s proving step in front pulls its time down")
  assert.equal(proving.away, fresh[0].away)
  assert.equal(proving.parts, 8)
  assert.deepEqual(sending, fresh[1], "sending moved from front to away, so it teaches no time")
})

test("a payment that fails while proving teaches nothing", () => {
  let now = 0
  const pace = createWorkPace(native())
  const timing = followWorkPace(pace, front(), () => now)
  timing.saw(words(0))
  now = 9_000
  timing.saw(words(0, { outcome: "failed", subtitle: "Failed" }))
  assert.deepEqual(pace.estimate("send", 2), createWorkPace(native()).estimate("send", 2))
})

test("the progress is 90% by the steps' times in front and never full while the payment runs", () => {
  const pace = [
    { front: 10, away: 30 },
    { front: 2, away: 4 },
  ]
  assert.equal(progressOf(pace, 0, 0), 0)
  assert.ok(Math.abs(progressOf(pace, 0, 12_000) - 0.9) < 1e-9)
  assert.ok(progressOf(pace, 0, 6_000) < progressOf(pace, 0, 12_000))
  assert.ok(
    Math.round(progressOf(pace, 0, 60_000) * 100) < 100,
    "it never reads as done, even rounded",
  )
  assert.ok(progressOf(pace, 0, 600_000) < 1)
})

test("steps are timed by the payment's clock, from each step's last beat, so the passkey teaches nothing", () => {
  const pace = createWorkPace(native())
  const timing = followWorkPace(pace, front(), () => 99_000)
  timing.saw(words(0, { subtitle: "Confirm with your passkey" }), 0)
  timing.saw(words(0), 20_000)
  timing.saw(words(1), 26_000)
  timing.saw(words(2, { outcome: "sent", subtitle: "Sent" }), 26_500)
  const [proving, sending] = pace.estimate("send", 2)
  const usual = createWorkPace(native()).estimate("send", 2)
  assert.equal(proving.front, usual[0].front + (6 - usual[0].front) * 0.3)
  assert.equal(sending.front, usual[1].front + (0.5 - usual[1].front) * 0.3)
})

test("a payment that fails while sending keeps what its proving taught", () => {
  const pace = createWorkPace(native())
  const timing = followWorkPace(pace, front(), () => 0)
  timing.saw(words(0), 0)
  timing.saw(words(1), 6_000)
  timing.saw(words(1, { outcome: "failed", subtitle: "Failed" }), 7_000)
  const [proving, sending] = pace.estimate("send", 2)
  const usual = createWorkPace(native()).estimate("send", 2)
  assert.equal(proving.front, usual[0].front + (6 - usual[0].front) * 0.3)
  assert.deepEqual(sending, usual[1])
})
