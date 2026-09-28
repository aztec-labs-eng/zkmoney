/**
 * The periodic chain check: passes on the scheduler's cadence, the lag pushed into the boot
 * context, and, on a confirmed disagreement, the ordered shutdown before the error screen.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ChainMismatchError,
  NODE_CHAIN_POLL_MS,
  admit,
  isRefused,
  resetSessionAdmission,
  type NodeChainState,
} from "@obsidion/front-core"

const h = vi.hoisted(() => ({
  order: [] as string[],
  boot: {
    bootStatus: "ready" as "booting" | "ready" | "error",
    monitor: undefined as unknown,
    setNodeLag: vi.fn(),
    markRefused: vi.fn(),
    failBoot: vi.fn(),
  },
  disposeResolver: vi.fn(async () => {}),
  disposeReorg: vi.fn(async () => {}),
  disposeTracker: vi.fn(async () => {}),
}))

vi.mock("../src/ui/PxeBoot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ui/PxeBoot")>()),
  usePxeBoot: () => h.boot,
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({
    nodeUrl: "https://node.test",
    endpoints: {
      node: { source: "settings", isDefault: false },
      l1Rpc: { source: "default", isDefault: true },
    },
    l1RpcUrl: "https://rpc.test",
  }),
}))
vi.mock("../src/features/operations/OperationsMount", () => ({
  disposeOperationsResolver: () => h.disposeResolver(),
}))
vi.mock("../src/features/notifications/reorgMonitorHandle", () => ({
  disposeReorgMonitor: () => h.disposeReorg(),
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({
  disposeWithdrawalTracker: () => h.disposeTracker(),
}))

import { NodeChainMount, SHUTDOWN_DEADLINE_MS } from "../src/features/chain/NodeChainMount"

/** A monitor whose state the test pushes; passes are counted. */
function fakeMonitor() {
  const listeners = new Set<(state: NodeChainState) => void>()
  let state: NodeChainState = { status: "ok", disposed: false }
  return {
    runPass: vi.fn(async () => ({ kind: "ok" })),
    dispose: vi.fn(() => {
      h.order.push("monitor.dispose")
      state = { ...state, disposed: true }
    }),
    getState: () => state,
    subscribe: (listener: (s: NodeChainState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit(next: Partial<NodeChainState>) {
      state = { ...state, ...next }
      for (const listener of listeners) listener(state)
    },
  }
}

let container: HTMLDivElement
let root: Root
let visibility: DocumentVisibilityState = "visible"
const show = (v: DocumentVisibilityState) => {
  visibility = v
  document.dispatchEvent(new Event("visibilitychange"))
}

beforeEach(() => {
  vi.useFakeTimers()
  visibility = "visible"
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility)
  resetSessionAdmission()
  h.order = []
  h.boot.bootStatus = "ready"
  h.boot.monitor = fakeMonitor()
  h.boot.setNodeLag.mockClear()
  h.boot.markRefused.mockReset().mockImplementation(() => h.order.push("markRefused"))
  h.boot.failBoot.mockReset().mockImplementation(() => h.order.push("failBoot"))
  h.disposeResolver.mockReset().mockImplementation(async () => {
    h.order.push("resolver.dispose")
  })
  h.disposeReorg.mockReset().mockImplementation(async () => {
    h.order.push("reorg.dispose")
  })
  h.disposeTracker.mockReset().mockImplementation(async () => {
    h.order.push("tracker.dispose")
  })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const monitor = () => h.boot.monitor as ReturnType<typeof fakeMonitor>
const mount = () => act(async () => root.render(<NodeChainMount />))
const settle = () => act(async () => vi.advanceTimersByTimeAsync(0))

describe("NodeChainMount", () => {
  it("runs the first periodic pass one poll interval after boot, none on mount", async () => {
    await mount()
    expect(monitor().runPass).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTimeAsync(NODE_CHAIN_POLL_MS))
    expect(monitor().runPass).toHaveBeenCalledTimes(1)
    expect(monitor().runPass).toHaveBeenCalledWith({ phase: "periodic" })
  })

  it("pushes the lag into the boot context on behind and clears it on ok", async () => {
    await mount()
    expect(h.boot.setNodeLag).toHaveBeenLastCalledWith(undefined)
    await act(async () => monitor().emit({ status: "behind", behindBy: 4 }))
    expect(h.boot.setNodeLag).toHaveBeenLastCalledWith({ checkpoints: 4 })
    await act(async () => monitor().emit({ status: "ok", behindBy: undefined }))
    expect(h.boot.setNodeLag).toHaveBeenLastCalledWith(undefined)
  })

  it("passes nothing while hidden and exactly once on return", async () => {
    await mount()
    show("hidden")
    await act(async () => vi.advanceTimersByTimeAsync(NODE_CHAIN_POLL_MS * 3))
    expect(monitor().runPass).not.toHaveBeenCalled()
    await act(async () => show("visible"))
    expect(monitor().runPass).toHaveBeenCalledTimes(1)
  })

  it("schedules nothing without a monitor (an unverified boot)", async () => {
    h.boot.monitor = undefined
    await mount()
    await act(async () => vi.advanceTimersByTimeAsync(NODE_CHAIN_POLL_MS * 2))
    expect(h.boot.setNodeLag).not.toHaveBeenCalled()
  })

  it("a confirmed disagreement with nothing admitted shuts the session down in order, once", async () => {
    await mount()
    const reason = new ChainMismatchError({ field: "checkpointed", expected: 10, got: 11 })
    await act(async () => monitor().emit({ status: "disagrees", reason }))
    await settle()
    expect(isRefused()).toBe(true)
    expect(h.order).toEqual([
      "markRefused",
      "resolver.dispose",
      "reorg.dispose",
      "monitor.dispose",
      "tracker.dispose",
      "failBoot",
    ])
    expect(h.boot.failBoot).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "chain-mismatch", field: "checkpointed" }),
    )
    expect(h.boot.failBoot.mock.calls[0]![0].title).toContain("https://node.test")
    await act(async () => monitor().emit({ status: "disagrees", reason }))
    await settle()
    expect(h.boot.failBoot).toHaveBeenCalledTimes(1)
  })

  it("stops every loop at once, then waits for admitted work before the error screen", async () => {
    await mount()
    const release = admit()
    const reason = new ChainMismatchError({ field: "archive" })
    await act(async () => monitor().emit({ status: "disagrees", reason }))
    await settle()
    expect(isRefused()).toBe(true)
    expect(h.order).toEqual([
      "markRefused",
      "resolver.dispose",
      "reorg.dispose",
      "monitor.dispose",
      "tracker.dispose",
    ])
    expect(h.boot.failBoot).not.toHaveBeenCalled()
    await act(async () => release())
    await settle()
    expect(h.order.slice(5)).toEqual(["failBoot"])
    expect(h.boot.failBoot).toHaveBeenCalledWith(expect.objectContaining({ field: "archive" }))
  })

  it("shows the error screen at the shutdown deadline when admitted work never ends", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await mount()
    admit()
    await act(async () =>
      monitor().emit({ status: "disagrees", reason: new ChainMismatchError({ field: "archive" }) }),
    )
    await act(async () => vi.advanceTimersByTimeAsync(SHUTDOWN_DEADLINE_MS - 1))
    expect(h.boot.failBoot).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTimeAsync(1))
    await settle()
    expect(h.order).toEqual([
      "markRefused",
      "resolver.dispose",
      "reorg.dispose",
      "monitor.dispose",
      "tracker.dispose",
      "failBoot",
    ])
  })

  it("stops the other loops at once although the resolver's disposal never ends, and shows the screen at the deadline", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    h.disposeResolver.mockImplementation(() => {
      h.order.push("resolver.dispose")
      return new Promise<void>(() => {})
    })
    await mount()
    await act(async () =>
      monitor().emit({ status: "disagrees", reason: new ChainMismatchError({ field: "archive" }) }),
    )
    await settle()
    expect(h.order).toEqual([
      "markRefused",
      "resolver.dispose",
      "reorg.dispose",
      "monitor.dispose",
      "tracker.dispose",
    ])
    expect(h.boot.failBoot).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTimeAsync(SHUTDOWN_DEADLINE_MS))
    await settle()
    expect(h.order.slice(5)).toEqual(["failBoot"])
  })

  it("still ends on the error screen when a disposal throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    h.disposeReorg.mockRejectedValue(new Error("boom"))
    await mount()
    await act(async () =>
      monitor().emit({ status: "disagrees", reason: new ChainMismatchError({ field: "proven" }) }),
    )
    await settle()
    expect(h.disposeTracker).toHaveBeenCalledTimes(1)
    expect(h.boot.failBoot).toHaveBeenCalledTimes(1)
  })
})
