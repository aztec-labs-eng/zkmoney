/**
 * The boot-path binding and its guard: bind from the pointers, subscribe first, and reload this
 * tab when another tab moves the session pointers away from what it is bound to.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ lockOut: vi.fn(), reload: vi.fn() }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  peekAuthService: () => ({ lockOut: h.lockOut }),
}))

const {
  __resetSessionBindingForTests,
  bindSession,
  boundSession,
  setActiveCredentialId,
  setActiveStorageId,
  clearActiveStorage,
} = await import("../src/platform/storage/activeStorage")
const { __disarmSessionGuardForTests, initSessionBinding } = await import(
  "../src/features/identity/sessionPointerGuard"
)
const { CLAIM_STASH_KEY } = await import("../src/features/paylink/claimStash")

const foreign = (key: string | null, newValue: string | null = null) =>
  window.dispatchEvent(new StorageEvent("storage", { key, newValue }))

describe("initSessionBinding", () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    h.lockOut.mockClear()
    h.reload.mockClear()
    __disarmSessionGuardForTests()
    __resetSessionBindingForTests("uninitialized")
    Object.defineProperty(window, "location", { value: { reload: h.reload }, writable: true })
  })

  it("binds the session the pointers name", () => {
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    expect(initSessionBinding()).toEqual({ storageId: "aaa", credentialId: "cred-a" })
    expect(boundSession()).toEqual({ storageId: "aaa", credentialId: "cred-a" })
  })

  it("binds to no account when there are no pointers", () => {
    expect(initSessionBinding()).toBeNull()
    expect(boundSession()).toBeNull()
  })

  it("a foreign pointer change drops the key and this tab's claim stash, then reloads", () => {
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    initSessionBinding()
    sessionStorage.setItem(CLAIM_STASH_KEY, "link")
    // Another tab entered account B: its writes land, then the event reaches this tab.
    setActiveStorageId("bbb")
    foreign("webwallet.storageId", "bbb")
    expect(h.lockOut).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem(CLAIM_STASH_KEY)).toBeNull()
    expect(h.reload).toHaveBeenCalledTimes(1)
    // The binding itself never moves on a foreign change; the reload rebinds.
    expect(boundSession()).toEqual({ storageId: "aaa", credentialId: "cred-a" })
  })

  it("a foreign logout (pointers removed, or a full clear) reloads too", () => {
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    initSessionBinding()
    clearActiveStorage()
    foreign("webwallet.credentialId")
    expect(h.reload).toHaveBeenCalledTimes(1)
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    localStorage.clear()
    foreign(null)
    expect(h.reload).toHaveBeenCalledTimes(2)
  })

  it("the same value, an unrelated key, and this tab's own commit change nothing", () => {
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    initSessionBinding()
    foreign("webwallet.storageId", "aaa")
    foreign("obsidion.aaa.obsidion_contacts", "x")
    // A same-tab commit rebinds before any event; an echo of that value from another tab is no change.
    setActiveStorageId("bbb")
    setActiveCredentialId("cred-b")
    bindSession({ storageId: "bbb", credentialId: "cred-b" })
    foreign("webwallet.storageId", "bbb")
    expect(h.lockOut).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
  })

  it("arms once: a second call returns the binding and adds no listener", () => {
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    initSessionBinding()
    initSessionBinding()
    setActiveStorageId("bbb")
    foreign("webwallet.storageId", "bbb")
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
})
