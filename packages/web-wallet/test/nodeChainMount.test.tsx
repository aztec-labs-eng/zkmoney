/**
 * The periodic chain check: passes on the scheduler's cadence, the lag pushed into the boot
 * context, and a confirmed disagreement logged.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChainMismatchError, NODE_CHAIN_POLL_MS, type NodeChainState } from "@obsidion/front-core"

const h = vi.hoisted(() => ({
  boot: {
    bootStatus: "ready" as "booting" | "ready" | "error",
    monitor: undefined as unknown,
    setNodeLag: vi.fn(),
  },
}))

vi.mock("../src/ui/PxeBoot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ui/PxeBoot")>()),
  usePxeBoot: () => h.boot,
}))

import { NodeChainMount } from "../src/features/chain/NodeChainMount"

/** A monitor whose state the test pushes; passes are counted. */
function fakeMonitor() {
  const listeners = new Set<(state: NodeChainState) => void>()
  let state: NodeChainState = { status: "ok", disposed: false }
  return {
    runPass: vi.fn(async () => ({ kind: "ok" })),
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
  h.boot.bootStatus = "ready"
  h.boot.monitor = fakeMonitor()
  h.boot.setNodeLag.mockClear()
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

  it("a confirmed disagreement clears the lag and is logged; the session keeps running", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await mount()
    await act(async () => monitor().emit({ status: "behind", behindBy: 2 }))
    const reason = new ChainMismatchError({ field: "checkpointed", expected: 10, got: 11 })
    await act(async () => monitor().emit({ status: "disagrees", behindBy: undefined, reason }))
    expect(h.boot.setNodeLag).toHaveBeenLastCalledWith(undefined)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("disagrees with L1"), reason)
    expect(h.boot).not.toHaveProperty("failBoot")
  })
})
