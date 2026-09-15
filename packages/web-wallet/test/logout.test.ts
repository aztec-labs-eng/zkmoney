import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ showReportableError: vi.fn() }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: h.showReportableError }))

import { logout } from "../src/features/identity/logout"
import { saveWalletIdentity, loadWalletIdentity } from "../src/features/identity/walletIdentity"
import {
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
  writeCachedMsk,
} from "../src/platform/storage/activeStorage"

describe("logout", () => {
  const assign = vi.fn()
  beforeEach(() => {
    localStorage.clear()
    assign.mockClear()
    h.showReportableError.mockClear()
    Object.defineProperty(window, "location", { value: { assign }, writable: true })
  })

  it("clears the identity and the active account pointers, then hard-reloads", async () => {
    saveWalletIdentity({ handle: "@alice", address: "0xa", claimedAt: 1 })
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    writeCachedMsk({ v: 1, storageId: "aaa", credentialId: "cred-a", msk: `0x${"11".repeat(32)}` })
    localStorage.setItem("obsidion.aaa.obsidion_contacts", "keep")
    await logout()
    expect(loadWalletIdentity()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(getActiveCredentialId()).toBeNull()
    expect(readCachedMsk()).toBeNull()
    expect(localStorage.getItem("obsidion.aaa.obsidion_contacts")).toBe("keep")
    expect(assign).toHaveBeenCalledWith("/claim")
  })

  it("a store that refuses the removal is reported and nothing reloads", async () => {
    setActiveStorageId("aaa")
    writeCachedMsk({ v: 1, storageId: "aaa", credentialId: "cred-a", msk: `0x${"11".repeat(32)}` })
    const blocked = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    try {
      await logout()
    } finally {
      blocked.mockRestore()
    }
    expect(h.showReportableError).toHaveBeenCalledWith(
      expect.any(Error),
      "identity:logout",
      expect.objectContaining({ message: expect.stringContaining("sign out") }),
    )
    expect(assign).not.toHaveBeenCalled()
  })
})
