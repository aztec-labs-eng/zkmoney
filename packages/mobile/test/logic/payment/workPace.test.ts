import assert from "node:assert/strict"
import { test } from "node:test"
import type { LiveNotificationCopy } from "../../../src/logic/payment/liveNotificationCopy.ts"
import {
  createWorkPace,
  followWorkPace,
  LONGEST_S,
  progressOf,
  seed,
  workBar,
  type WorkPaceNative,
} from "../../../src/logic/payment/workPace.ts"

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
  for (let i = 0; i < 15; i++) pace.record("send", 0, 2, { front: 9, away: 0 }, 8)
  assert.ok(Math.abs(pace.estimate("send", 2)[0].front - 9) < 0.1)
  pace.record("send", 0, 2, { front: 109, away: 0 }, 8)
  assert.ok(pace.estimate("send", 2)[0].front < 59)
})

test("each kind, and the app in front or away, learn apart", () => {
  const pace = createWorkPace(native())
  pace.record("send", 0, 2, { front: 9, away: 0 }, 8)
  assert.deepEqual(pace.estimate("withdraw", 2), createWorkPace(native()).estimate("withdraw", 2))
  assert.equal(pace.estimate("send", 2)[0].away, seed("send", 0, 2).away)
})

test("a step that moved away early teaches its time away, from what was left of it", () => {
  const pace = createWorkPace(native())
  const usual = seed("send", 0, 2)
  pace.record("send", 0, 2, { front: usual.front / 4, away: 30 }, 8)
  const [proving] = pace.estimate("send", 2)
  assert.equal(proving.front, usual.front)
  assert.equal(proving.away, usual.away + (40 - usual.away) * 0.3)
})

test("a step mostly done in front before it moved away, or that waited on a suspended page, teaches only its proof steps", () => {
  const pace = createWorkPace(native())
  const usual = seed("send", 0, 2)
  pace.record("send", 0, 2, { front: usual.front * 0.8, away: 50 }, 9)
  pace.record("send", 0, 2, { front: 0, away: LONGEST_S + 1 }, 9)
  const [proving] = pace.estimate("send", 2)
  assert.deepEqual(proving, { ...usual, parts: 9 })
})

test("the pace the phone learned is there at the next launch, and an unreadable one starts again", () => {
  const kept = native()
  createWorkPace(kept).record("send", 0, 2, { front: 9, away: 0 }, 8)
  assert.notEqual(createWorkPace(kept).estimate("send", 2)[0].front, seed("send", 0, 2).front)
  const fresh = createWorkPace(native()).estimate("send", 2)
  for (const unreadable of ["not json", '{"send.2.0":{"front":"9","away":1e308,"parts":-1}}']) {
    kept.kept = unreadable
    assert.deepEqual(createWorkPace(kept).estimate("send", 2), fresh)
  }
})

test("the phone keeps only what it learned, so the seeds of a later release still reach it", () => {
  const kept = native()
  createWorkPace(kept).record("send", 0, 2, { front: 9, away: 0 }, 8)
  createWorkPace(kept).record("send", 1, 2, { front: LONGEST_S + 1, away: 0 }, 0)
  assert.deepEqual(JSON.parse(kept.kept ?? "{}"), {
    "send.2.0": {
      front: seed("send", 0, 2).front + (9 - seed("send", 0, 2).front) * 0.3,
      parts: 8,
    },
    "send.2.1": {},
  })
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
  timing.saw(words(2, { outcome: "sent", subtitle: "Sent" }))
  const [proving, sending] = pace.estimate("send", 2)
  const fresh = createWorkPace(native()).estimate("send", 2)
  assert.ok(proving.front < fresh[0].front, "a 5 s proving step in front pulls its time down")
  assert.equal(proving.away, fresh[0].away)
  assert.equal(proving.parts, 8)
  assert.equal(sending.front, fresh[1].front, "sending ran away")
  assert.equal(sending.away, fresh[1].away + (0.5 - fresh[1].away) * 0.3)
})

test("the timing says whether the app left during the step that began at a time", () => {
  let now = 0
  const app = front()
  const timing = followWorkPace(createWorkPace(native()), app, () => now)
  timing.saw(words(0), 1_000)
  assert.equal(timing.leftDuring(1_000), false)
  now = 3_000
  app.set("background")
  now = 4_000
  app.set("active")
  assert.equal(timing.leftDuring(1_000), true)
  assert.equal(timing.leftDuring(500), false, "another step")
  timing.saw(words(1), 6_000)
  assert.equal(timing.leftDuring(6_000), false)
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

const pace = [
  { front: 10, away: 40, parts: 4 },
  { front: 1, away: 2 },
]

test("each step is as wide on the bar as it usually takes in front, and keeps its proof steps", () => {
  const { marks, steps } = workBar(pace)
  assert.equal(marks[0], 0)
  assert.equal((marks[1] - marks[0]) / (marks[2] - marks[1]), 10)
  assert.deepEqual(
    steps.map((step) => step.parts),
    [4, undefined],
  )
})

test("the creep covers 90% of a step by the time it usually takes, more slowly away", () => {
  const [proving] = workBar(pace).steps
  assert.ok(Math.abs((1 - proving.front) ** 10 - 0.1) < 1e-9)
  assert.ok(Math.abs((1 - proving.away) ** 40 - 0.1) < 1e-9)
})

test("the bar keeps its tail and the wait before the work inside the first step", () => {
  const { marks, waitingEnd, tail } = workBar(pace)
  assert.ok(waitingEnd > tail && waitingEnd < marks[1] / 2)
  assert.ok(tail < marks[2] - marks[1], "the shortest step still has room for the tail")
})
