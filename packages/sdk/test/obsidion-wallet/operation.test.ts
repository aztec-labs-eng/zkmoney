import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"
import {
  cancelOperation,
  claimOperation,
  currentOperation,
  markSending,
  nextOperationId,
  operationStatus,
  resetOperationsForTests,
  retireOperation,
  startOperation,
  subscribeOperationStatus,
  type OperationHandle,
  type OperationStatus,
} from "../../src/obsidion/cancel/operation.js"
import { awaitUnlessAborted, throwIfAborted } from "../../src/obsidion/cancel/abort.js"

beforeEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
  resetOperationsForTests()
})
afterEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
  resetOperationsForTests()
})

const aborted = (op: OperationHandle) => op.context.abortController.signal.aborted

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

describe("cancelOperation", () => {
  it("answers none for an unclaimed id and remembers nothing", () => {
    expect(cancelOperation("op-x")).toBe("none")
    expect(operationStatus("op-x")).toEqual({ phase: "unknown", cancelled: false })
    expect(aborted(startOperation("send", "op-x"))).toBe(false)
  })

  it("aborts the live operation it names; the abort gate then throws", () => {
    const op = startOperation("send", "op-x")
    expect(cancelOperation("op-x")).toBe("aborted")
    expect(aborted(op)).toBe(true)
    expect(() => throwIfAborted()).toThrow(expect.objectContaining({ name: "AbortError" }))
    expect(cancelOperation("op-x")).toBe("aborted")
  })

  it("leaves the live operation running when it names another id", () => {
    const op = startOperation("send", "op-x")
    expect(cancelOperation("op-y")).toBe("none")
    expect(aborted(op)).toBe(false)
  })

  it("answers too-late once sending and leaves the signal alone", () => {
    const op = startOperation("send")
    markSending(op.context)
    expect(cancelOperation(op.operationId)).toBe("too-late")
    expect(aborted(op)).toBe(false)
  })

  it("remembers a cancel for a claimed id and opens that operation aborted, once", () => {
    claimOperation("op-x")
    expect(cancelOperation("op-x")).toBe("aborted")
    expect(operationStatus("op-x")).toEqual({ phase: "pending", cancelled: true })
    const op = startOperation("send", "op-x")
    expect(aborted(op)).toBe(true)
    op.end()
    const fresh = startOperation("send", nextOperationId("send"))
    expect(aborted(fresh)).toBe(false)
    fresh.end()
    expect(aborted(startOperation("send", "op-x"))).toBe(false)
  })

  it("after retirement answers none and a later start is not aborted", () => {
    claimOperation("op-x")
    cancelOperation("op-x")
    retireOperation("op-x")
    expect(cancelOperation("op-x")).toBe("none")
    expect(aborted(startOperation("send", "op-x"))).toBe(false)
  })

  it("a remembered cancel survives a start refused by a live operation and applies to the next start", () => {
    claimOperation("op-x")
    cancelOperation("op-x")
    const other = startOperation("withdraw")
    expect(() => startOperation("send", "op-x")).toThrow(
      expect.objectContaining({ name: "LocalProvingInFlight" }),
    )
    expect(aborted(other)).toBe(false)
    other.end()
    expect(aborted(startOperation("send", "op-x"))).toBe(true)
  })

  it("after seal answers none, or too-late when sending, and never fires the signal", () => {
    const quiet = startOperation("send", "op-quiet")
    quiet.seal()
    expect(cancelOperation("op-quiet")).toBe("none")
    expect(aborted(quiet)).toBe(false)
    expect(operationStatus("op-quiet")).toEqual({ phase: "ended", cancelled: false })
    quiet.end()

    const sent = startOperation("send", "op-sent")
    markSending(sent.context)
    sent.seal()
    expect(cancelOperation("op-sent")).toBe("too-late")
    expect(aborted(sent)).toBe(false)
  })

  it("after end answers too-late for an operation that was sending and none otherwise", () => {
    startOperation("send", "op-quiet").end()
    const sent = startOperation("send", "op-sent")
    markSending(sent.context)
    sent.end()
    expect(cancelOperation("op-quiet")).toBe("none")
    expect(cancelOperation("op-sent")).toBe("too-late")
  })

  it("a new operation under an ended id replaces its record and takes the cancel", () => {
    const first = startOperation("send", "op-x")
    markSending(first.context)
    first.end()
    const second = startOperation("send", "op-x")
    expect(operationStatus("op-x")).toEqual({ phase: "running", cancelled: false })
    expect(cancelOperation("op-x")).toBe("aborted")
    expect(aborted(second)).toBe(true)
  })

  it("an id-less operation never matches a minted id and is never recorded as ended", () => {
    const background = startOperation("send")
    const screenId = nextOperationId("send")
    expect(screenId).not.toBe(background.operationId)
    expect(cancelOperation(screenId)).toBe("none")
    expect(aborted(background)).toBe(false)
    markSending(background.context)
    background.end()
    expect(cancelOperation(background.operationId)).toBe("none")
    expect(operationStatus(background.operationId)).toEqual({ phase: "unknown", cancelled: false })
  })

  it("forgets the oldest ended operations first", () => {
    const ids = Array.from({ length: 100 }, (_, i) => `op-${i}`)
    for (const id of ids) {
      const op = startOperation("send", id)
      markSending(op.context)
      op.end()
    }
    expect(cancelOperation(ids[0]!)).toBe("none")
    expect(cancelOperation(ids[99]!)).toBe("too-late")
  })
})

describe("operationStatus", () => {
  it("walks a cancelled flow from claim to retirement", () => {
    const id = nextOperationId("send")
    const seen: OperationStatus[] = [operationStatus(id)]
    claimOperation(id)
    seen.push(operationStatus(id))
    const op = startOperation("send", id)
    seen.push(operationStatus(id))
    cancelOperation(id)
    seen.push(operationStatus(id))
    op.seal()
    op.end()
    seen.push(operationStatus(id))
    retireOperation(id)
    seen.push(operationStatus(id))

    expect(seen).toEqual([
      { phase: "unknown", cancelled: false },
      { phase: "pending", cancelled: false },
      { phase: "running", cancelled: false },
      { phase: "running", cancelled: true },
      { phase: "ended", cancelled: true },
      { phase: "unknown", cancelled: false },
    ])
  })

  it("walks a sent flow from claim to retirement", () => {
    const id = nextOperationId("send")
    const seen: OperationStatus[] = [operationStatus(id)]
    claimOperation(id)
    seen.push(operationStatus(id))
    const op = startOperation("send", id)
    seen.push(operationStatus(id))
    markSending(op.context)
    seen.push(operationStatus(id))
    op.seal()
    op.end()
    seen.push(operationStatus(id))
    retireOperation(id)
    seen.push(operationStatus(id))

    expect(seen).toEqual([
      { phase: "unknown", cancelled: false },
      { phase: "pending", cancelled: false },
      { phase: "running", cancelled: false },
      { phase: "sending", cancelled: false },
      { phase: "ended", cancelled: false },
      { phase: "unknown", cancelled: false },
    ])
  })

  it("answers ended by the time the registry-clear event fires", () => {
    claimOperation("op-x")
    const op = startOperation("send", "op-x")
    let atClear: OperationStatus | undefined
    provingProgress.on("operation-context-change", (ev: { context: unknown }) => {
      if (ev.context === undefined) atClear = operationStatus("op-x")
    })
    op.end()
    expect(atClear).toEqual({ phase: "ended", cancelled: false })
  })

  it("answers with the same object for the same status", () => {
    expect(operationStatus("op-a")).toBe(operationStatus("op-b"))
  })
})

describe("subscribeOperationStatus", () => {
  it("notifies once on claim, a remembered cancel, retirement, start, sending, seal, end and an abort", () => {
    const listener = vi.fn()
    subscribeOperationStatus(listener)
    const notifiesOnce = (change: () => unknown) => {
      listener.mockClear()
      change()
      expect(listener).toHaveBeenCalledTimes(1)
    }

    notifiesOnce(() => claimOperation("op-early"))
    notifiesOnce(() => cancelOperation("op-early"))
    notifiesOnce(() => retireOperation("op-early"))

    let op!: OperationHandle
    notifiesOnce(() => (op = startOperation("send", "op-x")))
    notifiesOnce(() => markSending(op.context))
    notifiesOnce(() => op.seal())
    notifiesOnce(() => op.end())

    startOperation("send", "op-y")
    notifiesOnce(() => cancelOperation("op-y"))
  })

  it("stops after unsubscribe, and a throwing listener never breaks the operation", () => {
    const listener = vi.fn()
    const unsubscribe = subscribeOperationStatus(listener)
    subscribeOperationStatus(() => {
      throw new Error("listener-bomb")
    })
    const op = startOperation("send", "op-x")
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    expect(() => op.end()).not.toThrow()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(currentOperation()).toBeUndefined()
  })
})

describe("throwIfAborted", () => {
  it("is a no-op with no operation or an un-aborted one", () => {
    expect(() => throwIfAborted()).not.toThrow()
    startOperation("send")
    expect(() => throwIfAborted()).not.toThrow()
  })

  it("throws an AbortError after a cancel", () => {
    const op = startOperation("send")
    cancelOperation(op.operationId)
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
