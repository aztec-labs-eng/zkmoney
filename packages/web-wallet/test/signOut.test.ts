/** Signing out drops the key and this tab's binding whatever the store does; the wizard keeps its pointers. */
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ clear: vi.fn() }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  peekAuthService: () => ({ clear: h.clear }),
}))

const { signOut } = await import("../src/features/identity/signOut")
const {
  bindSession,
  boundSession,
  getActiveStorageId,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
  writeCachedMsk,
} = await import("../src/platform/storage/activeStorage")

const cache = { v: 1 as const, storageId: "s", credentialId: "c", msk: `0x${"11".repeat(32)}` }

describe("signOut", () => {
  beforeEach(() => {
    localStorage.clear()
    h.clear.mockClear()
    setActiveStorageId("s")
    setActiveCredentialId("c")
    writeCachedMsk(cache)
    bindSession({ storageId: "s", credentialId: "c" })
  })

  it("drops the cache, the pointers and the binding, and ends the in-memory session", async () => {
    await signOut()
    expect(readCachedMsk()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(boundSession()).toBeNull()
    expect(h.clear).toHaveBeenCalledTimes(1)
  })

  it("keeping the pointers keeps the binding too; the cache still goes", async () => {
    await signOut({ keepPointers: true })
    expect(readCachedMsk()).toBeNull()
    expect(getActiveStorageId()).toBe("s")
    expect(boundSession()).toEqual({ storageId: "s", credentialId: "c" })
    expect(h.clear).toHaveBeenCalledTimes(1)
  })

  it("a store that refuses still ends the in-memory session and unbinds the tab", async () => {
    const blocked = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    try {
      await expect(signOut()).rejects.toThrow(/blocked/)
    } finally {
      blocked.mockRestore()
    }
    expect(h.clear).toHaveBeenCalledTimes(1)
    expect(boundSession()).toBeNull()
  })
})
