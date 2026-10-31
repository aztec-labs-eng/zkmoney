import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { walletStorage } from "../../../src/platform/storage/walletStorage"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { openTestSession } from "../../support/session"
import { closeSession, openedSession, session } from "../../../src/session/session"

import { type ErrorModalPayload, subscribeErrorModal } from "../../../src/errors/errorModal"
import { logout } from "../../../src/features/identity/logout"
import { saveWalletIdentity, loadWalletIdentity } from "../../../src/session/account"
import {
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
} from "../../../src/platform/storage/activeStorage"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { testPage } from "../../support/page"

const page = testPage()
const deviceDb = page.database

describe("logout", () => {
  const assign = vi.fn()
  const stopPxe = vi.fn(async () => {})
  const reports: ErrorModalPayload[] = []
  let unsubscribe = () => {}
  beforeEach(() => {
    localStorage.clear()
    assign.mockClear()
    stopPxe.mockClear()
    reports.length = 0
    unsubscribe = subscribeErrorModal((payload) => reports.push(payload))
    Object.defineProperty(window, "location", { value: { assign }, writable: true })
  })
  afterEach(() => unsubscribe())

  it("clears the active session, stops the PXE, then hard-reloads", async () => {
    saveWalletIdentity({ handle: "@alice", address: "0xa", claimedAt: 1 })
    await writeDeviceKeys(deviceDb, { storageId: "aaa" })
    await writeDeviceKeys(deviceDb, { credentialId: "cred-a" })
    await writeDeviceKeys(deviceDb, {
      msk: JSON.stringify({
        v: 1,
        storageId: "aaa",
        credentialId: "cred-a",
        msk: `0x${"11".repeat(32)}`,
      }),
    })
    walletStorage.setItem("obsidion.aaa.obsidion_contacts", "keep")
    await logout(page, stopPxe)
    expect(loadWalletIdentity()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(getActiveCredentialId()).toBeNull()
    expect(readCachedMsk()).toBeNull()
    expect(walletStorage.getItem("obsidion.aaa.obsidion_contacts")).toBe("keep")
    expect(stopPxe).toHaveBeenCalledOnce()
    expect(assign).toHaveBeenCalledWith("/claim")
    expect(stopPxe.mock.invocationCallOrder[0]).toBeLessThan(assign.mock.invocationCallOrder[0])
  })

  it("keeps a session for every read until the page leaves", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa" })
    const open = openTestSession()
    const reads: unknown[] = []
    const stop = openedSession.subscribe(() => {
      try {
        reads.push(session())
      } catch (e) {
        reads.push(e)
      }
    })
    await logout(page, stopPxe)
    stop()
    expect(assign).toHaveBeenCalledWith("/claim")
    expect(reads.every((read) => read === open)).toBe(true)
    expect(session()).toBe(open)
    closeSession()
  })

  it("a store that refuses the removal is reported and nothing reloads", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa" })
    await writeDeviceKeys(deviceDb, {
      msk: JSON.stringify({
        v: 1,
        storageId: "aaa",
        credentialId: "cred-a",
        msk: `0x${"11".repeat(32)}`,
      }),
    })
    await walletStorage.flush()
    testWalletDbs().onApply = () => {
      throw new Error("blocked")
    }
    await logout(page, stopPxe)
    expect(reports).toEqual([
      expect.objectContaining({
        context: "identity:logout",
        detail: expect.stringContaining("blocked"),
      }),
    ])
    expect(stopPxe).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })

  it("reports a PXE shutdown failure and does not reload into a locked store", async () => {
    const failure = new Error("PXE did not stop")
    stopPxe.mockRejectedValueOnce(failure)

    await logout(page, stopPxe)

    expect(reports).toEqual([
      expect.objectContaining({ context: "identity:logout", detail: failure.stack }),
    ])
    expect(assign).not.toHaveBeenCalled()
  })
})
