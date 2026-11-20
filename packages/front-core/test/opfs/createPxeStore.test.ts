import { describe, expect, it, vi } from "vitest"
import { opfsAvailable } from "../../src/opfs/createPxeStore"

function stubStorage(getDirectory: () => Promise<unknown>) {
  Object.defineProperty(navigator, "storage", { value: { getDirectory }, configurable: true })
  Object.defineProperty(navigator, "locks", { value: { request: vi.fn() }, configurable: true })
}

describe("opfsAvailable", () => {
  it("is true where the origin has a storage directory and Web Locks", async () => {
    stubStorage(async () => ({}))
    expect(await opfsAvailable()).toBe(true)
  })

  it("is false when getDirectory rejects, as in Safari's private mode", async () => {
    stubStorage(() => Promise.reject(new DOMException("unknown transient reason", "UnknownError")))
    expect(await opfsAvailable()).toBe(false)
  })
})
