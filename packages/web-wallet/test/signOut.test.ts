/**
 * Signing out ends the in-memory session at the call, then removes the tuple under the session lock
 * and unbinds the tab only once the store has let it go; the wizard keeps its pointers. Every
 * user-initiated sign-out also clears the tuple out of other rollups' partitions and the top level.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ lockOut: vi.fn() }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  peekAuthService: () => ({ lockOut: h.lockOut }),
}))

const { signOut } = await import("../src/features/identity/signOut")
const {
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
  writeCachedMsk,
} = await import("../src/platform/storage/activeStorage")
const { rollupKey } = await import("../src/platform/storage/rollupStorage")

const cache = { v: 1 as const, storageId: "s", credentialId: "c", msk: `0x${"11".repeat(32)}` }

const seedOtherSessions = () => {
  localStorage.setItem("rollup.other.webwallet.msk", "theirs")
  localStorage.setItem("rollup.other.webwallet.storageId", "sid")
  localStorage.setItem("rollup.other.webwallet.credentialId", "cred")
  localStorage.setItem("rollup.other.webwallet.identity", "id")
  localStorage.setItem("webwallet.msk", "legacy")
}

const otherSessionsCleared = () =>
  localStorage.getItem("rollup.other.webwallet.msk") === null &&
  localStorage.getItem("rollup.other.webwallet.storageId") === null &&
  localStorage.getItem("rollup.other.webwallet.credentialId") === null &&
  localStorage.getItem("webwallet.msk") === null

describe("signOut", () => {
  beforeEach(() => {
    localStorage.clear()
    h.lockOut.mockClear()
    setActiveStorageId("s")
    setActiveCredentialId("c")
    writeCachedMsk(cache)
  })

  it("ends the in-memory session at the call, then drops the cache and the pointers", async () => {
    const pending = signOut()
    // The fence is synchronous: nothing reads the key back while the lock is pending.
    expect(h.lockOut).toHaveBeenCalledTimes(1)
    await pending
    expect(readCachedMsk()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(getActiveCredentialId()).toBeNull()
  })

  it("clears the tuple out of every other partition and the top level, and nothing else", async () => {
    seedOtherSessions()
    await signOut()
    expect(otherSessionsCleared()).toBe(true)
    expect(localStorage.getItem("rollup.other.webwallet.identity")).toBe("id")
  })

  it("keeping the pointers keeps them; the cache still goes, here and elsewhere", async () => {
    seedOtherSessions()
    await signOut({ keepPointers: true })
    expect(readCachedMsk()).toBeNull()
    expect(getActiveStorageId()).toBe("s")
    expect(getActiveCredentialId()).toBe("c")
    expect(otherSessionsCleared()).toBe(true)
    expect(h.lockOut).toHaveBeenCalledTimes(1)
  })

  it("clears at once, then again under the session lock, so a commit landing in between goes too", async () => {
    seedOtherSessions()
    let release!: () => void
    const held = navigator.locks.request(
      "webwallet.session",
      () => new Promise<void>((resolve) => (release = resolve)),
    )
    const pending = signOut()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(h.lockOut).toHaveBeenCalledTimes(1)
    expect(readCachedMsk()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(localStorage.getItem("rollup.other.webwallet.msk")).toBe("theirs")
    setActiveStorageId("s")
    setActiveCredentialId("c")
    writeCachedMsk({ ...cache, credentialId: "committed" })
    localStorage.setItem("rollup.other.webwallet.credentialId", "committed")
    release()
    await held
    await pending
    expect(readCachedMsk()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(getActiveCredentialId()).toBeNull()
    expect(otherSessionsCleared()).toBe(true)
  })

  it("a local-only sign-out leaves other partitions alone", async () => {
    seedOtherSessions()
    await signOut({ keepPointers: true, localOnly: true })
    expect(readCachedMsk()).toBeNull()
    expect(getActiveStorageId()).toBe("s")
    expect(localStorage.getItem("rollup.other.webwallet.msk")).toBe("theirs")
    expect(localStorage.getItem("webwallet.msk")).toBe("legacy")
  })

  it("a removal that fails half-way keeps the pointers, and a retry finishes the job", async () => {
    const original = Storage.prototype.removeItem
    let refuseOnce = true
    const blocked = vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (refuseOnce && key === rollupKey("webwallet.msk")) {
          refuseOnce = false
          throw new Error("blocked")
        }
        return original.call(this, key)
      })
    try {
      await expect(signOut()).rejects.toThrow(/blocked/)
      expect(readCachedMsk()).not.toBeNull()
      expect(getActiveStorageId()).toBe("s")
      expect(getActiveCredentialId()).toBe("c")
      await signOut()
    } finally {
      blocked.mockRestore()
    }
    expect(readCachedMsk()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(getActiveCredentialId()).toBeNull()
    expect(h.lockOut).toHaveBeenCalledTimes(2)
  })

  it("a store that refuses still ends the in-memory session, and leaves the pointers it kept", async () => {
    const blocked = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    try {
      await expect(signOut()).rejects.toThrow(/blocked/)
    } finally {
      blocked.mockRestore()
    }
    expect(h.lockOut).toHaveBeenCalledTimes(1)
    expect(getActiveStorageId()).toBe("s")
    expect(getActiveCredentialId()).toBe("c")
  })
})
