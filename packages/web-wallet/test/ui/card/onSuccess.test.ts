// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { onSuccess } from "../../../src/ui/card/useAction"

describe("onSuccess", () => {
  it("runs the follow-up after a success only, so a failed action keeps its panel and its error", () => {
    const close = vi.fn()
    onSuccess(close)({ value: 1 })
    expect(close).toHaveBeenCalledTimes(1)
    onSuccess(close)(undefined)
    expect(close).toHaveBeenCalledTimes(1)
  })
})
