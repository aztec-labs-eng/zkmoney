import assert from "node:assert/strict"
import { test } from "node:test"
import type { LiveNotificationCopy } from "../../../src/logic/payment/liveNotificationCopy.ts"
import {
  BEAT_MS,
  CURRENT_MS,
  ENDED_HELD_MS,
  ENDED_SHOWN_MS,
  showLiveActivityWidget,
  type LiveActivityWidgetProps,
} from "../../../src/logic/payment/liveActivityWidget.ts"

const NOW = 1_764_676_800_000

const words = (
  subtitle: string,
  done: number,
  outcome?: "sent" | "failed",
): LiveNotificationCopy => ({
  title: "Sending $25.00 to @leo",
  subtitle,
  kind: "send",
  done,
  total: 2,
  stalled: "Open zk.money to finish",
  ...(outcome && { outcome }),
})

type Call =
  | { kind: "start" | "update"; props: LiveActivityWidgetProps; until?: number }
  | { kind: "end"; id: number; policy: unknown; props?: LiveActivityWidgetProps }

/** A phone whose activities, clock and front the test drives. */
function phone({ left = 0, front = false } = {}) {
  const state = {
    now: NOW,
    front,
    refuse: false,
    beats: new Set<() => void>(),
    later: [] as { at: number; run: () => void }[],
  }
  const calls: Call[] = []
  const activity = (id: number) => ({
    update: async (props: LiveActivityWidgetProps, staleDate?: Date) =>
      void calls.push({ kind: "update", props, ...(staleDate && { until: staleDate.getTime() }) }),
    end: async (policy?: unknown, props?: LiveActivityWidgetProps) =>
      void calls.push({ kind: "end", id, policy, ...(props && { props }) }),
  })
  const factory = {
    start(props: LiveActivityWidgetProps, _url?: string, staleDate?: Date) {
      if (state.refuse) throw new Error("Live Activities are off")
      calls.push({ kind: "start", props, until: staleDate!.getTime() })
      return activity(0) as never
    },
    getInstances: () => Array.from({ length: left }, (_, i) => activity(i + 1)) as never,
  }
  const clock = {
    now: () => state.now,
    every(run: () => void, ms: number) {
      assert.equal(ms, BEAT_MS)
      state.beats.add(run)
      return () => void state.beats.delete(run)
    },
    after(run: () => void, ms: number) {
      state.later.push({ at: state.now + ms, run })
    },
  }
  const shown = showLiveActivityWidget(factory, () => state.front, clock)
  const beat = () => {
    state.now += BEAT_MS
    for (const run of state.beats) run()
  }
  const wait = (ms: number) => {
    state.now += ms
    for (const later of state.later.filter(({ at }) => at <= state.now)) later.run()
    state.later = state.later.filter(({ at }) => at > state.now)
  }
  return { state, calls, shown, beat, wait }
}

test("the Live Activity starts with the payment's first words and says each step, current for a while", () => {
  const { state, calls, shown } = phone({ front: true })
  shown.describe(words("Proving privately…", 0))
  state.now += 4_000
  shown.describe(words("Sending to the network…", 1))
  const since = NOW
  assert.deepEqual(calls, [
    {
      kind: "start",
      props: {
        title: "Sending $25.00 to @leo",
        subtitle: "Proving privately…",
        stalled: "Open zk.money to finish",
        kind: "send",
        done: 0,
        total: 2,
        since,
      },
      until: NOW + CURRENT_MS,
    },
    {
      kind: "update",
      props: {
        title: "Sending $25.00 to @leo",
        subtitle: "Sending to the network…",
        stalled: "Open zk.money to finish",
        kind: "send",
        done: 1,
        total: 2,
        since,
      },
      until: NOW + 4_000 + CURRENT_MS,
    },
  ])
})

test("the app keeps telling the Live Activity it is current, so it goes stale once iOS suspends the app", () => {
  const { state, calls, shown, beat } = phone()
  shown.describe(words("Proving privately…", 0))
  beat()
  beat()
  assert.deepEqual(
    calls.map((call) => call.kind === "end" || call.until! - NOW),
    [CURRENT_MS, BEAT_MS + CURRENT_MS, 2 * BEAT_MS + CURRENT_MS],
  )
  shown.describe(words("Sent", 2, "sent"))
  assert.equal(state.beats.size, 0)
})

test("a stall says to open the app at once, until the next step", () => {
  const { state, calls, shown, beat } = phone()
  shown.describe(words("Proving privately…", 0))
  shown.stalled()
  beat()
  assert.equal(calls.length, 2)
  assert.ok(calls[1]!.kind === "update" && calls[1]!.until! < state.now)
  shown.describe(words("Sending to the network…", 1))
  beat()
  assert.deepEqual(
    calls.slice(2).map((call) => call.kind === "update" && call.until! - state.now),
    [CURRENT_MS - BEAT_MS, CURRENT_MS],
  )
})

const endedProps = (outcome: "sent" | "failed", done: number): LiveActivityWidgetProps => ({
  ...words(outcome === "sent" ? "Sent" : "Failed", done, outcome),
  since: NOW,
})

test("a payment ends when the native module says so: away it says how in the island for a few seconds, then on the Lock Screen for a minute, and in front it goes at once", () => {
  const away = phone()
  away.shown.describe(words("Sending to the network…", 1))
  away.shown.describe(words("Sent", 2, "sent"))
  away.shown.describe(null)
  assert.deepEqual(away.calls.slice(1), [])
  away.shown.ended(true)
  assert.deepEqual(away.calls.slice(1), [{ kind: "update", props: endedProps("sent", 2) }])
  away.wait(ENDED_HELD_MS)
  assert.deepEqual(away.calls.slice(2), [
    {
      kind: "end",
      id: 0,
      policy: { after: new Date(NOW + ENDED_HELD_MS + ENDED_SHOWN_MS) },
      props: endedProps("sent", 2),
    },
  ])
  const front = phone({ front: true })
  front.shown.describe(words("Proving privately…", 0))
  front.shown.ended(false)
  assert.deepEqual(front.calls.slice(1), [
    { kind: "end", id: 0, policy: "immediate", props: endedProps("failed", 0) },
  ])
})

test("a payment the app saw no outcome for ends as failed where it stood, as iOS's own card does, and goes at once once the app is open", () => {
  const { state, calls, shown, wait } = phone()
  shown.describe(words("Sending to the network…", 1))
  shown.describe(null)
  shown.ended(false)
  state.front = true
  wait(ENDED_HELD_MS)
  assert.deepEqual(calls.slice(1), [
    { kind: "update", props: endedProps("failed", 1) },
    { kind: "end", id: 0, policy: "immediate", props: endedProps("failed", 1) },
  ])
})

test("activities a previous run left end at once, and a refused start tries again at the next step", () => {
  const { state, calls, shown } = phone({ left: 2 })
  assert.deepEqual(calls, [
    { kind: "end", id: 1, policy: "immediate" },
    { kind: "end", id: 2, policy: "immediate" },
  ])
  state.refuse = true
  shown.describe(words("Proving privately…", 0))
  shown.stalled()
  assert.equal(calls.length, 2)
  assert.equal(state.beats.size, 0)
  state.refuse = false
  shown.describe(words("Sending to the network…", 1))
  assert.deepEqual(
    calls.slice(2).map((call) => call.kind === "start" && [call.props.subtitle, call.props.since]),
    [["Sending to the network…", NOW]],
  )
})

test("iOS's own card replaces the Live Activity while iOS holds the payment, until it ends", () => {
  const { state, calls, shown, beat } = phone({ front: true })
  shown.describe(words("Proving privately…", 0))
  shown.held(true)
  shown.describe(words("Sending to the network…", 1))
  beat()
  shown.stalled()
  shown.ended(true)
  assert.deepEqual(
    calls.map((call) => call.kind + (call.kind === "end" ? ` ${call.policy}` : "")),
    ["start", "end immediate"],
  )
  assert.equal(state.beats.size, 0)
  shown.describe(words("Proving privately…", 0))
  assert.equal(calls.at(-1)!.kind, "start")
})

test("the Live Activity comes back at the next step once iOS ends its own card first", () => {
  const { state, calls, shown } = phone({ front: true })
  shown.describe(words("Proving privately…", 0))
  shown.held(true)
  state.now += 60_000
  shown.held(false)
  shown.describe(words("Sending to the network…", 1))
  assert.deepEqual(
    calls.map((call) => [call.kind, call.props?.subtitle]),
    [
      ["start", "Proving privately…"],
      ["end", undefined],
      ["start", "Sending to the network…"],
    ],
  )
  assert.equal(calls.at(-1)!.props?.since, NOW)
})

test("the Live Activity stays when iOS won't hold the payment", () => {
  const { calls, shown } = phone({ front: true })
  shown.describe(words("Proving privately…", 0))
  shown.held(false)
  shown.describe(words("Sending to the network…", 1))
  assert.deepEqual(
    calls.map((call) => call.kind),
    ["start", "update"],
  )
})
