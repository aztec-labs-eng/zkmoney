import { createPace, type Pace } from "@obsidion/core/cadence"
import { afterEach, beforeEach, expect, vi } from "vitest"
import { openDatabase, type Database } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { readyOf, type Service, type ServiceState } from "../../src/engine/runtime/service"
import { memoryStore, type ReadonlyStore } from "../../src/engine/store/store"

type Task = { readonly name: string }
type Milestones = {
  after(after: never, signal?: AbortSignal): Promise<boolean>
  reached(milestone: never): boolean
}
type Start = (
  tasks: readonly Task[],
  deps: {
    db: Database
    milestones: Milestones
    visible: ReadonlyStore<boolean>
    pace: Pace
    now: () => number
    sinceLoad: () => number
  },
) => { stop(): void }

export const flush = () => vi.advanceTimersByTimeAsync(0)

export function fakeClock() {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
}

export function later<T>(name: string) {
  const state = memoryStore<ServiceState<T>>({ status: "pending" })
  const ready = (signal?: AbortSignal) => readyOf(state.readonly, name, signal)
  const service: Service<T> = { ...state.readonly, name, ready, retry() {}, close() {} }
  return {
    service,
    ready: (value: T) => state.set({ status: "ready", value }),
    lose: () => state.set({ status: "pending" }),
  }
}

const reachedAll: Milestones = { after: async () => true, reached: () => false }

export function sessions(start: Start, milestones = reachedAll) {
  const db = openDatabase(memoryBackend())
  const visible = memoryStore(true)
  const pace = createPace()
  const tasks: Task[] = []
  const started: { stop(): void }[] = []
  return {
    tasks,
    visible,
    start: () =>
      void started.push(
        start(tasks, {
          db,
          milestones,
          visible: visible.readonly,
          pace,
          now: () => Date.now(),
          sinceLoad: () => performance.now(),
        }),
      ),
    stop: () => started.at(-1)?.stop(),
    hide: () => visible.set(false),
    show: () => visible.set(true),
    end: () => started.forEach((r) => r.stop()),
  }
}

type Sessions = ReturnType<typeof sessions>
export type Step = [label: string, act: () => void, ms: number, runs: number]

export async function table(steps: Step[], runs: () => number): Promise<void> {
  for (const [label, act, ms, expected] of steps) {
    act()
    await vi.advanceTimersByTimeAsync(ms)
    expect(runs(), label).toBe(expected)
  }
}

export const periodicSteps = (h: Sessions, ready: () => void, every: number): Step[] => [
  ["start, a need pending", h.start, every, 0],
  ["the need is ready", ready, 0, 1],
  ["visible", () => {}, every, 2],
  ["hidden", h.hide, 4 * every, 2],
  ["show", h.show, 0, 3],
  ["stop", h.stop, 4 * every, 3],
  ["restart", h.start, 0, 4],
]

export const onceSteps = (h: Sessions, ready: () => void): Step[] => [
  ["start, a need pending", h.start, 60_000, 0],
  ["the need is ready", ready, 0, 1],
  ["hidden", h.hide, 60_000, 1],
  ["show", h.show, 60_000, 1],
  ["stop", h.stop, 60_000, 1],
  ["restart", h.start, 0, 2],
]
