import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { walletStorage } from "../../../src/platform/storage/walletStorage"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { openTestSession } from "../../support/session"

import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { onReported } from "../../support/errors"
import { logout } from "@obsidion/wallet-features/flows/identity/logout"
import { setIdentity, savedIdentity } from "../../support/identity"
import { cachedMsk } from "../../../src/platform/storage/activeStorage"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import {
  testPage,
  committed,
  closeTestSession,
  testCore,
  openedTestSession,
} from "../../support/page"
import { createSignupStash, memoryStore, openPageTasks, type Leaving } from "@obsidion/front-core"
import { tabStash } from "../../../src/platform/storage/tabStash"

const page = testPage(undefined, { profileRollupVersion: "r", features: {} } as never)
const deviceDb = page.database
const stopPxe = vi.fn(async () => {})
const CACHE = JSON.stringify({
  v: 1,
  storageId: "aaa",
  credentialId: "cred-a",
  msk: `0x${"11".repeat(32)}`,
})

describe("logout", () => {
  const assign = vi.fn()
  const reports: ErrorModalPayload[] = []
  let unsubscribe = () => {}
  let stopTasks = () => {}
  beforeEach(() => {
    localStorage.clear()
    assign.mockClear()
    stopPxe.mockClear()
    // Each test's page exit is a fresh page's, over a PXE whose shutdown the test scripts. Its own
    // exit state keeps the test page's exit, and the last test's, from running beside it.
    const leaving = memoryStore<Leaving>("no")
    const { tasks, wake, stop } = openPageTasks({ ...page, leaving, stopPxe })
    Object.assign(page, { leaving, tasks, wake })
    stopTasks = stop
    reports.length = 0
    unsubscribe = onReported((payload) => reports.push(payload))
    Object.defineProperty(window, "location", { value: { assign }, writable: true })
  })
  afterEach(() => {
    unsubscribe()
    stopTasks()
    vi.useRealTimers()
  })

  it("clears the active session, stops the PXE, then hard-reloads", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa", credentialId: "cred-a", msk: CACHE })
    await setIdentity({ handle: "@alice", address: "0xa", claimedAt: 1 })
    walletStorage.setItem("obsidion.aaa.obsidion_contacts", "keep")
    stopPxe.mockImplementationOnce(async () => void expect(page.leaving.get()).toBe("stopping"))
    await logout(page)
    expect(await savedIdentity("aaa")).toBeNull()
    expect(committed().storageId).toBeNull()
    expect(committed().credentialId).toBeNull()
    expect(cachedMsk(committed())).toBeNull()
    expect(walletStorage.getItem("obsidion.aaa.obsidion_contacts")).toBe("keep")
    expect(stopPxe).toHaveBeenCalledOnce()
    expect(assign).toHaveBeenCalledWith("/claim")
    expect(stopPxe.mock.invocationCallOrder[0]).toBeLessThan(assign.mock.invocationCallOrder[0])
  })

  it("ends the tab's signup, so the next one starts from a new draw", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa", msk: CACHE })
    page.signup.stashDrawnGrant("drawn", "grant")
    page.signup.setDrawnOffer("drawn")
    page.signup.setChosenTag({ tag: "drawn", route: "random" })
    page.signup.setTagDraft("typed")
    await logout(page)
    expect(page.signup.state.get()).toEqual({
      grant: undefined,
      drawnOffer: undefined,
      chosenTag: undefined,
      tagDraft: "",
    })
    expect(createSignupStash(tabStash).state.get()).toEqual(page.signup.state.get())
  })

  it("forgets a past user's check, so the next signup is not shown as verified", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa", msk: CACHE })
    page.pastUser.setVerified({
      account: "0xa",
      proof: "0x01",
      publicInputs: ["0x01", "0x02", "0x03", "0x04", "0x05"],
      tag: "picked",
    })
    await logout(page)
    expect(page.pastUser.state.get().verified).toBeUndefined()
  })

  it("keeps a session for every read until the page leaves", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa" })
    const open = openTestSession()
    const reads: unknown[] = []
    const stop = testCore().current.open.subscribe(() => {
      try {
        reads.push(openedTestSession())
      } catch (e) {
        reads.push(e)
      }
    })
    await logout(page)
    stop()
    expect(assign).toHaveBeenCalledWith("/claim")
    expect(reads.every((read) => read === open)).toBe(true)
    expect(openedTestSession()).toBe(open)
    closeTestSession()
  })

  it("stops the session's work before the PXE, so no task runs against a stopped PXE", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa" })
    const open = openTestSession()
    const pending = Symbol("pending")
    let stopped: boolean | symbol = pending
    stopPxe.mockImplementationOnce(async () => {
      const waits = open.milestones.after({ firstBalance: true })
      const later = new Promise<symbol>((resolve) => setTimeout(() => resolve(pending), 0))
      stopped = await Promise.race([waits, later])
    })
    await logout(page)
    expect(stopped).toBe(false)
    closeTestSession()
  })

  it("a store that refuses the removal is reported and nothing reloads", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa", msk: CACHE })
    await walletStorage.flush()
    testWalletDbs().onApply = () => {
      throw new Error("blocked")
    }
    await logout(page)
    expect(page.leaving.get()).toBe("no")
    expect(reports).toEqual([
      expect.objectContaining({
        context: "identity:logout",
        detail: expect.stringContaining("blocked"),
      }),
    ])
    expect(stopPxe).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })

  it("retries a failed PXE shutdown on its own, and reports nothing once it stops", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa", msk: CACHE })
    stopPxe.mockRejectedValueOnce(new Error("PXE did not stop"))
    vi.useFakeTimers()

    await logout(page)

    expect(assign).not.toHaveBeenCalled()
    expect(page.leaving.get()).toBe("stopping")
    await vi.advanceTimersByTimeAsync(500)
    expect(assign).toHaveBeenCalledWith("/claim")
    expect(stopPxe).toHaveBeenCalledTimes(2)
    expect(reports).toEqual([])
  })

  it("holds the signed-out page once every PXE shutdown retry fails, and its retry finishes the exit", async () => {
    await writeDeviceKeys(deviceDb, { storageId: "aaa", msk: CACHE })
    const failure = new Error("PXE did not stop")
    for (let i = 0; i < 4; i++) stopPxe.mockRejectedValueOnce(failure)
    vi.useFakeTimers()

    await logout(page)

    expect(committed().storageId).toBeNull()
    await vi.advanceTimersByTimeAsync(500 + 1_000 + 2_000)
    expect(page.leaving.get()).toBe("stuck")
    expect(stopPxe).toHaveBeenCalledTimes(4)
    expect(reports).toEqual([
      expect.objectContaining({
        context: "identity:logout",
        error: expect.objectContaining({ code: "identity.logoutFailed", cause: failure }),
      }),
    ])
    expect(assign).not.toHaveBeenCalled()

    reports[0]!.retry!.run()
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/claim"))
    expect(stopPxe).toHaveBeenCalledTimes(5)
    expect(page.leaving.get()).toBe("stopping")
  })
})
