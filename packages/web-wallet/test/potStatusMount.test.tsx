/** The background poll: it pushes a closed pot's payouts left behind, and leaves a settled pot be. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  pots: [] as { potAddress: string; fragment: string }[],
  seen: new Map<string, unknown>(),
  status: new Map<string, Record<string, unknown>>(),
  push: vi.fn(async () => [] as string[]),
}))

vi.mock("../src/config/env", () => ({ getConfig: () => ({ splitLinksEnabled: true }) }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/platform/storage/accountLocalStorage", () => ({ accountLocalStorage: {} }))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => ({}) }))
vi.mock("../src/features/paylink/potRoster", () => ({ knownPotContexts: async () => h.pots }))
vi.mock("../src/features/paylink/potSavingsSync", () => ({
  claimPotPaid: async () => undefined,
  potSaves: () => false,
  requestPotSavingsPass: vi.fn(),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  PotStatusStore: {
    get: () => ({
      get: async (pot: string) => h.seen.get(pot) ?? null,
      put: async (pot: string, snap: unknown) => void h.seen.set(pot, snap),
    }),
  },
  potStatusSnapshot: (_pot: unknown, status: Record<string, unknown>) => ({
    settled: status.ended !== null,
    pendingPayouts: status.pendingPayouts,
  }),
}))
vi.mock("../src/features/paylink/splitLink", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/features/paylink/splitLink")>()
  return {
    decodeSplitFragment: () => ({}),
    potGoalCheck: () => undefined,
    potHasCreditsToPush: real.potHasCreditsToPush,
    pushPotCredits: h.push,
    splitLinkStatus: async (_deps: unknown, fragment: string) => ({
      params: {},
      status: h.status.get(fragment),
    }),
    syncPotJoin: async () => undefined,
  }
})

const { PotStatusMount, POT_STATUS_POLL_MS } = await import(
  "../src/features/paylink/PotStatusMount"
)

const status = (over: Record<string, unknown>) => ({
  ended: "closed",
  expiresAt: 0n,
  slots: [0n, 0n],
  pendingPayouts: [],
  ...over,
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement("div")
  root = createRoot(container)
  h.pots = [
    { potAddress: "0xowed", fragment: "owed" },
    { potAddress: "0xdone", fragment: "done" },
  ]
  h.seen = new Map([["0xdone", { settled: true, pendingPayouts: [] }]])
  h.status = new Map([
    ["owed", status({ pendingPayouts: [{ memberIndex: 1, amount: 5n }] })],
    ["done", status({})],
  ])
  h.push.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe("PotStatusMount", () => {
  it("pushes a closed pot's payouts left behind and skips a settled one, on every poll", async () => {
    await act(async () => root.render(<PotStatusMount />))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.push).toHaveBeenCalledWith({}, "owed", { afterRefundDate: false, reason: "payout" })

    await act(async () => vi.advanceTimersByTimeAsync(POT_STATUS_POLL_MS))
    expect(h.push).toHaveBeenCalledTimes(2)
    expect(h.push.mock.calls.every((call) => (call as unknown[])[1] === "owed")).toBe(true)
  })
})
