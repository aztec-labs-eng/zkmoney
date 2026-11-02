// @vitest-environment node
/**
 * The sent links' rescan and claim sweep as a session task: it waits for the boot milestones, runs
 * every minute while visible, and reports whether its latest rebuild read every link.
 */
import { afterEach, expect, it, vi } from "vitest"
import { startRuntime, type ReadonlyStore } from "@obsidion/front-core"
import { paylinkSweep, type SweepPass } from "../../../src/features/paylink/paylinkTasks"
import { later, periodicSteps, sessions, table } from "../../../../front-core/test/engine/taskTable"

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
  vi.useRealTimers()
})

/** A pass whose rebuild answers `complete`, or throws when it is an Error. */
function fakePass(complete: () => boolean | Error | Promise<boolean>) {
  const calls = { rescans: 0, reconciles: 0 }
  const pass: SweepPass = {
    async rescan() {
      calls.rescans++
      const answer = await complete()
      if (answer instanceof Error) throw answer
      return answer
    },
    async reconcile() {
      calls.reconciles++
    },
  }
  return { pass, calls }
}

function harness(pass: SweepPass, milestones?: Parameters<typeof sessions>[1]) {
  const needs = {
    wallet: later<never>("wallet"),
    account: later<never>("account"),
    token: later<never>("token"),
    contractService: later<never>("contractService"),
  }
  const h = sessions(startRuntime, milestones)
  ends.push(h.end)
  const sweep = paylinkSweep(
    {
      wallet: needs.wallet.resource,
      account: needs.account.resource,
      token: needs.token.resource,
      contractService: needs.contractService.resource,
    },
    () => pass,
  )
  h.tasks.push(sweep.task)
  const ready = () => Object.values(needs).forEach((need) => need.ready({} as never))
  return { ...h, sweep, ready, lose: () => needs.wallet.lose() }
}

const seen = <T>(store: ReadonlyStore<T>) => {
  const values: T[] = []
  store.subscribe(() => values.push(store.get()))
  return values
}

it("sweeps once its needs are ready, every minute while visible, at once on show", async () => {
  vi.useFakeTimers()
  const { pass, calls } = fakePass(() => true)
  const h = harness(pass)
  await table(periodicSteps(h, h.ready, 60_000), () => calls.reconciles)
  expect(calls.rescans).toBe(calls.reconciles)
})

it("waits for the boot milestones before the first pass", async () => {
  vi.useFakeTimers()
  let reach: (reached: boolean) => void = () => {}
  const milestones = {
    after: () => new Promise<boolean>((resolve) => (reach = resolve)),
    reached: () => false,
  }
  const { pass, calls } = fakePass(() => true)
  const h = harness(pass, milestones as never)
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(calls.rescans).toBe(0)
  reach(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(calls.rescans).toBe(1)
  expect(h.sweep.rescanned.get()).toBe(true)
})

it("reads unknown before a pass, incomplete after a failed rebuild, and still sweeps", async () => {
  vi.useFakeTimers()
  const answers: Array<boolean | Error> = [new Error("node down"), false, true]
  const { pass, calls } = fakePass(() => answers.shift()!)
  const h = harness(pass)
  vi.spyOn(console, "warn").mockImplementation(() => {})
  expect(h.sweep.rescanned.get()).toBeUndefined()
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  expect([h.sweep.rescanned.get(), calls.reconciles]).toEqual([false, 1])
  await vi.advanceTimersByTimeAsync(60_000)
  expect([h.sweep.rescanned.get(), calls.reconciles]).toEqual([false, 2])
  await vi.advanceTimersByTimeAsync(60_000)
  expect([h.sweep.rescanned.get(), calls.reconciles]).toEqual([true, 3])
})

it("checks while a woken pass runs, not while the cadence's does", async () => {
  vi.useFakeTimers()
  let finish: (complete: boolean) => void = () => {}
  const { pass } = fakePass(() => new Promise<boolean>((resolve) => (finish = resolve)))
  const h = harness(pass)
  const checking = seen(h.sweep.checking)
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.sweep.checking.get()).toBe(true)
  finish(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(h.sweep.checking.get()).toBe(false)

  await vi.advanceTimersByTimeAsync(60_000)
  expect(h.sweep.checking.get()).toBe(false)
  finish(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(checking).toEqual([true, false])
})

it("a pass aborted mid-rebuild records nothing, sweeps nothing and stops checking", async () => {
  vi.useFakeTimers()
  let finish: (complete: boolean) => void = () => {}
  const { pass, calls } = fakePass(() => new Promise<boolean>((resolve) => (finish = resolve)))
  const h = harness(pass)
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  h.lose()
  finish(true)
  await vi.advanceTimersByTimeAsync(0)
  expect([h.sweep.rescanned.get(), calls.reconciles]).toEqual([undefined, 0])
  expect(h.sweep.checking.get()).toBe(false)
})
