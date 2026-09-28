/**
 * The admitted entry points against the real session counter: each enters before its first await
 * and releases once its work is persisted, and none starts once the session is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  SessionRefusedError,
  hasAdmitted,
  refuse,
  resetSessionAdmission,
  whenNothingAdmitted,
} from "@obsidion/front-core"

const h = vi.hoisted(() => ({ maybeRefuel: vi.fn<() => Promise<void>>() }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  FpcRefuelService: class {
    maybeRefuel() {
      return h.maybeRefuel()
    }
  },
}))
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: () => ({}),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111, fpcRefuelThreshold: 1n }),
  l1ChainFor: () => ({ id: 11155111 }),
  l1Transport: () => ({}),
}))

import { getOperationStore, runOperation } from "../src/features/operations/operations"
import { trackBackgroundProve } from "../src/features/provingGate"
import { maybeRefuelFpc } from "../src/features/fees/fpcRefuel"

function deferred<T = void>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

beforeEach(() => {
  localStorage.clear()
  resetSessionAdmission()
  h.maybeRefuel.mockReset().mockResolvedValue()
})

afterEach(() => vi.restoreAllMocks())

describe("runOperation", () => {
  it("is admitted synchronously, through the wait for a background proof, until its record is persisted", async () => {
    const proof = deferred()
    void trackBackgroundProve(() => proof.promise)
    const flow = deferred<string>()
    let began = false
    const store = getOperationStore()
    const begin = vi.spyOn(store, "begin")
    const running = runOperation({ operationId: "op-a", flow: "send", summary: "$1" }, async () => {
      began = true
      return flow.promise
    })
    // Before any await settled: admitted, the store not yet touched.
    expect(hasAdmitted()).toBe(true)
    expect(begin).not.toHaveBeenCalled()
    proof.resolve()
    await vi.waitFor(() => expect(began).toBe(true))
    expect(hasAdmitted()).toBe(true)
    let idle = false
    void whenNothingAdmitted().then(() => {
      idle = true
    })
    flow.resolve("done")
    await running
    expect(store.get("op-a")?.state).toBe("settled")
    await vi.waitFor(() => expect(idle).toBe(true))
  })

  it("rejects before touching the store once refused", async () => {
    refuse()
    const begin = vi.spyOn(getOperationStore(), "begin")
    const run = vi.fn()
    await expect(
      runOperation({ operationId: "op-b", flow: "send", summary: "$1" }, run),
    ).rejects.toBeInstanceOf(SessionRefusedError)
    expect(begin).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
    expect(hasAdmitted()).toBe(false)
  })
})

describe("trackBackgroundProve", () => {
  it("is admitted for the life of the proof", async () => {
    const proof = deferred()
    const run = trackBackgroundProve(() => proof.promise)
    expect(hasAdmitted()).toBe(true)
    proof.resolve()
    await run
    expect(hasAdmitted()).toBe(false)
  })

  it("starts nothing once refused, and tells the caller", async () => {
    refuse()
    const start = vi.fn(async () => {})
    await expect(trackBackgroundProve(start)).rejects.toBeInstanceOf(SessionRefusedError)
    expect(start).not.toHaveBeenCalled()
    expect(hasAdmitted()).toBe(false)
  })
})

describe("maybeRefuelFpc", () => {
  const deps = () => ({ wallet: { node: {} } as never, contractService: {} as never })

  it("holds an admission until the detached refuel settles", async () => {
    const refuel = deferred()
    h.maybeRefuel.mockReturnValue(refuel.promise)
    maybeRefuelFpc(deps())
    expect(h.maybeRefuel).toHaveBeenCalledTimes(1)
    expect(hasAdmitted()).toBe(true)
    refuel.resolve()
    await vi.waitFor(() => expect(hasAdmitted()).toBe(false))
  })

  it("launches nothing once refused", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    refuse()
    maybeRefuelFpc(deps())
    expect(h.maybeRefuel).not.toHaveBeenCalled()
    expect(hasAdmitted()).toBe(false)
  })
})
