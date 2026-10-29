import { describe, expect, it, vi } from "vitest"
import {
  loadPreviousAccountAddress,
  previousAccountAddress,
  savePreviousAccountAddress,
} from "../../../src/features/backupPasskey/previousAccountAddress"

const h = vi.hoisted(() => ({ items: new Map<string, string>(), writes: 0 }))

vi.mock("../../../src/platform/storage/WebStorageAdapter", () => ({
  webStorage: {
    getItemNow: (key: string) => h.items.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      h.writes++
      h.items.set(key, value)
    },
    removeItem: async (key: string) => {
      h.writes++
      h.items.delete(key)
    },
  },
}))

const PREVIOUS = `0x${"0d".repeat(32)}`

describe("previousAccountAddress", () => {
  it("knows the watcher's last finding on the next session open, writing only changes", async () => {
    loadPreviousAccountAddress()
    expect(previousAccountAddress.get()).toBeUndefined()

    savePreviousAccountAddress(PREVIOUS)
    savePreviousAccountAddress(PREVIOUS)
    expect(h.writes).toBe(1)
    savePreviousAccountAddress(undefined)
    savePreviousAccountAddress(PREVIOUS)
    await Promise.resolve()

    loadPreviousAccountAddress()
    expect(previousAccountAddress.get()).toBe(PREVIOUS)
    expect(h.writes).toBe(3)
  })
})
