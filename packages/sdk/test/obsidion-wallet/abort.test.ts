import { afterEach, describe, expect, it } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"
import { makeAbortError, throwIfAborted } from "../../src/obsidion/cancel/abort.js"
import { cancelOperation, startOperation } from "../../src/obsidion/cancel/operation.js"

afterEach(() => {
  provingProgress.clearOperationContext()
})

describe("cancel/abort helpers", () => {
  it("makeAbortError returns an Error named AbortError", () => {
    const e = makeAbortError()
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("AbortError")
  })

  it("throwIfAborted throws the same shape once the live operation is cancelled", () => {
    const op = startOperation("send")
    cancelOperation(op.operationId)
    let caught: unknown
    try {
      throwIfAborted()
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).name).toBe("AbortError")
  })
})
