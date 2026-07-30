import { beforeEach, describe, expect, it } from "vitest"
import { WEB_STORAGE_PREFIX, WebStorageAdapter } from "../src/platform/storage/WebStorageAdapter"

describe("WebStorageAdapter", () => {
  const adapter = new WebStorageAdapter()

  beforeEach(() => localStorage.clear())

  it("round-trips values", async () => {
    await adapter.setItem("k", "v")
    expect(await adapter.getItem("k")).toBe("v")
  })

  it("returns null for missing keys", async () => {
    expect(await adapter.getItem("missing")).toBeNull()
  })

  it("removes and clears", async () => {
    await adapter.setItem("a", "1")
    await adapter.setItem("b", "2")
    await adapter.removeItem("a")
    expect(await adapter.getItem("a")).toBeNull()
    expect(await adapter.getItem("b")).toBe("2")
    await adapter.clear()
    expect(await adapter.getItem("b")).toBeNull()
  })

  it("namespaces its keys and clear() leaves foreign keys alone", async () => {
    await adapter.setItem("mine", "1")
    localStorage.setItem("webwallet.identity", "keep")
    expect(localStorage.getItem(`${WEB_STORAGE_PREFIX}mine`)).toBe("1")
    await adapter.clear()
    expect(await adapter.getItem("mine")).toBeNull()
    expect(localStorage.getItem("webwallet.identity")).toBe("keep")
  })
})
