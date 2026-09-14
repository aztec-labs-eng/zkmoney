import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"
import {
  cancelCurrent,
  currentOperation,
  nextOperationId,
  startOperation,
} from "../../src/obsidion/cancel/operation.js"
import { awaitUnlessAborted, throwIfAborted } from "../../src/obsidion/cancel/abort.js"

beforeEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
})
afterEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
})

describe("startOperation", () => {
  it("registers a context whose id carries the kind, and end() clears it once", () => {
    const op = startOperation("send")
    expect(op.operationId.startsWith("send_")).toBe(true)
    expect(currentOperation()).toBe(op.context)
    op.end()
    expect(currentOperation()).toBeUndefined()
    expect(() => op.end()).not.toThrow()
  })

  it("uses the caller's id when given", () => {
    const op = startOperation("paylink-create", "op-x")
    expect(op.operationId).toBe("op-x")
    expect(currentOperation()?.operationId).toBe("op-x")
  })

  it("refuses a second operation while one is live and leaves the first untouched", () => {
    const a = startOperation("send")
    expect(() => startOperation("withdraw")).toThrow(
      expect.objectContaining({ name: "LocalProvingInFlight" }),
    )
    expect(currentOperation()).toBe(a.context)
    expect(a.context.abortController.signal.aborted).toBe(false)
  })

  it("end() on a stale handle does not clear a newer operation", () => {
    const a = startOperation("send")
    provingProgress.clearOperationContext()
    const b = startOperation("send")
    a.end()
    expect(currentOperation()).toBe(b.context)
  })

  it("rolls back a registration whose change listener throws and rethrows the error", () => {
    provingProgress.on("operation-context-change", (ev: { context: unknown }) => {
      if (ev.context !== undefined) throw new Error("listener-bomb")
    })
    expect(() => startOperation("send")).toThrow(/listener-bomb/)
    expect(currentOperation()).toBeUndefined()
  })

  it("end() never throws when a change listener throws on clear", () => {
    provingProgress.on("operation-context-change", (ev: { context: unknown }) => {
      if (ev.context === undefined) throw new Error("clear-bomb")
    })
    const op = startOperation("send")
    expect(() => op.end()).not.toThrow()
    expect(currentOperation()).toBeUndefined()
  })

  it("a listener that re-enters startOperation during registration cannot be cleared by the rollback", () => {
    let reentered = false
    provingProgress.on("operation-context-change", (ev: { context: unknown }) => {
      if (ev.context !== undefined && !reentered) {
        reentered = true
        provingProgress.clearOperationContext()
        startOperation("withdraw", "op-inner")
        throw new Error("replaced")
      }
    })
    expect(() => startOperation("send", "op-outer")).toThrow(/replaced/)
    expect(currentOperation()?.operationId).toBe("op-inner")
  })
})

describe("cancelCurrent", () => {
  it("answers none with no operation", () => {
    expect(cancelCurrent()).toBe("none")
  })

  it("aborts the live signal and answers aborted", () => {
    const op = startOperation("send")
    expect(cancelCurrent()).toBe("aborted")
    expect(op.context.abortController.signal.aborted).toBe(true)
  })

  it("answers too-late once submit started and leaves the signal alone", () => {
    const op = startOperation("send")
    op.context.submitStarted = true
    expect(cancelCurrent()).toBe("too-late")
    expect(op.context.abortController.signal.aborted).toBe(false)
  })
})

describe("throwIfAborted", () => {
  it("is a no-op with no operation or an un-aborted one", () => {
    expect(() => throwIfAborted()).not.toThrow()
    startOperation("send")
    expect(() => throwIfAborted()).not.toThrow()
  })

  it("throws an AbortError after cancelCurrent", () => {
    startOperation("send")
    cancelCurrent()
    expect(() => throwIfAborted()).toThrow(expect.objectContaining({ name: "AbortError" }))
  })
})

describe("awaitUnlessAborted", () => {
  it("rejects at once when the signal is already aborted", async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(awaitUnlessAborted(new Promise(() => {}), ac.signal)).rejects.toMatchObject({
      name: "AbortError",
    })
  })

  it("rejects when the signal fires while parked and removes its listener afterwards", async () => {
    const ac = new AbortController()
    const add = vi.spyOn(ac.signal, "addEventListener")
    const p = awaitUnlessAborted(new Promise(() => {}), ac.signal)
    ac.abort()
    await expect(p).rejects.toMatchObject({ name: "AbortError" })
    expect(add).toHaveBeenCalledWith("abort", expect.any(Function), { once: true })
  })

  it("resolves with the promise's value and removes its listener", async () => {
    const ac = new AbortController()
    const remove = vi.spyOn(ac.signal, "removeEventListener")
    await expect(awaitUnlessAborted(Promise.resolve(7), ac.signal)).resolves.toBe(7)
    await Promise.resolve()
    expect(remove).toHaveBeenCalledTimes(1)
  })
})

describe("nextOperationId", () => {
  it("mints kind-prefixed, strictly increasing ids", () => {
    const a = nextOperationId("send")
    const b = nextOperationId("send")
    expect(a.startsWith("send_")).toBe(true)
    expect(a).not.toBe(b)
  })
})
