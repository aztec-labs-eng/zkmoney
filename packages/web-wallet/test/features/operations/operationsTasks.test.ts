/**
 * The session's operation tasks run once the wallet is ready. The settle pass keeps a 10 s pace
 * while visible; the sweep runs once per session and ends only what started by the time the tab
 * became the active tab: anything later is this tab's own.
 */
import { afterEach, expect, it, vi } from "vitest"
import {
  createActivity,
  createWithdrawals,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type Resource,
  type ResourceState,
  type Runtime,
  type Task,
} from "@obsidion/front-core"
import { getOperationStore } from "../../../src/features/operations/operations"
import {
  interruptedSweep,
  operationsSettle,
} from "../../../src/features/operations/operationsTasks"

const db = openDatabase(memoryBackend())
const runtimes: Runtime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
  vi.useRealTimers()
})

/** A runtime per start, each a session, over one task and a wallet the test makes ready. */
function harness(build: (wallet: Resource<{ node: never }>) => Task) {
  const wallet = memoryStore<ResourceState<{ node: never }>>({ status: "pending" })
  const visible = memoryStore(true)
  const task = build({ ...wallet.readonly, name: "wallet", demand() {}, retry() {}, close() {} })
  let runtime: Runtime | undefined
  return {
    visible,
    ready: () => wallet.set({ status: "ready", value: { node: "node" as never } }),
    start: () => {
      runtime = startRuntime([task], {
        db,
        milestones: { after: async () => true, reached: () => false },
        visible: visible.readonly,
      })
      runtimes.push(runtime)
    },
    stop: () => runtime?.stop(),
  }
}

it("settles sent operations once the wallet is ready, every 10 s while visible, at once on show", async () => {
  vi.useFakeTimers()
  const resolveSent = vi.fn(async () => {})
  const h = harness((wallet) => operationsSettle({ wallet, operations: { resolveSent } }))
  const steps: [string, () => void, number, number][] = [
    ["start without a wallet", () => h.start(), 10_000, 0],
    ["the wallet is ready", () => h.ready(), 0, 1],
    ["visible", () => {}, 10_000, 2],
    ["hidden", () => h.visible.set(false), 60_000, 2],
    ["show", () => h.visible.set(true), 0, 3],
    ["stop", () => h.stop(), 60_000, 3],
    ["restart", () => h.start(), 0, 4],
  ]
  for (const [label, act, ms, runs] of steps) {
    act()
    await vi.advanceTimersByTimeAsync(ms)
    expect(resolveSent, label).toHaveBeenCalledTimes(runs)
  }
  expect(resolveSent).toHaveBeenLastCalledWith("node")
})

it("sweeps once the wallet is ready, up to when the tab became active, and once per session", async () => {
  const store = getOperationStore()
  const begin = async (operationId: string, startedAt: number) => {
    await store.begin({ operationId, flow: "send", summary: "$5", scope: null }, startedAt)
    await store.markProving(operationId, startedAt)
  }
  await begin("before", 4_000)
  await begin("after", 6_000)
  const states = () => Object.fromEntries(store.list().map((r) => [r.operationId, r.state]))
  const h = harness((wallet) =>
    interruptedSweep({
      wallet,
      db,
      activity: createActivity({ db }),
      withdrawals: createWithdrawals({ db }),
      operations: store,
      activeSince: () => 5_000,
    }),
  )
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
  h.start()
  await settle()
  expect(states()).toEqual({ before: "local", after: "local" })

  h.ready()
  await vi.waitFor(() => expect(states()).toEqual({ before: "failed", after: "local" }))

  await begin("later", 4_500)
  h.visible.set(false)
  h.visible.set(true)
  h.stop()
  await settle()
  expect(states().later).toBe("local")

  h.start()
  await vi.waitFor(() => expect(states().later).toBe("failed"))
  expect(states().after).toBe("local")
})
