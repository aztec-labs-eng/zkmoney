import { beforeEach, describe, expect, it, vi } from "vitest"
import { logout } from "../src/features/identity/logout"
import { saveWalletIdentity, loadWalletIdentity } from "../src/features/identity/walletIdentity"
import {
  getActiveCredentialId,
  getActiveStorageId,
  setActiveCredentialId,
  setActiveStorageId,
} from "../src/platform/storage/activeStorage"

describe("logout", () => {
  const assign = vi.fn()
  beforeEach(() => {
    localStorage.clear()
    Object.defineProperty(window, "location", { value: { assign }, writable: true })
  })

  it("clears the identity and the active account pointers, then hard-reloads", () => {
    saveWalletIdentity({ handle: "@alice", address: "0xa", claimedAt: 1 })
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    localStorage.setItem("obsidion.aaa.obsidion_contacts", "keep")
    logout()
    expect(loadWalletIdentity()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(getActiveCredentialId()).toBeNull()
    expect(localStorage.getItem("obsidion.aaa.obsidion_contacts")).toBe("keep")
    expect(assign).toHaveBeenCalledWith("/claim")
  })
})
