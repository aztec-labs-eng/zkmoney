// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  INBOX_ID,
  MSK,
  build,
  builtInbox,
  create,
  createThroughBackoff,
  createWith,
  deleteFile,
  expectNoCapCheck,
  fakeClient,
  inboxWith,
  installations,
  opfsClose,
  opfsInit,
  resetSdk,
  revokeInstallations,
} from "../../support/fakeXmtpSdk"

vi.mock("@xmtp/browser-sdk", async () => (await import("../../support/fakeXmtpSdk")).sdkModule)

import { XMTP_BUILD_RETRY_MS } from "../../../src/platform/xmtp/WebXmtpClient"

beforeEach(() => {
  resetSdk()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("WebXmtpClient revoked installation", () => {
  const DB_PATH = `xmtp-local-${INBOX_ID}.db3`

  it("deletes the database of an installation the network no longer lists and registers anew", async () => {
    const revoked = fakeClient({ inboxId: INBOX_ID, listed: false })
    build.mockResolvedValue(revoked)
    const fresh = fakeClient({ inboxId: INBOX_ID })
    create.mockResolvedValue(fresh)
    inboxWith(installations(10))
    const client = await createWith(await builtInbox(INBOX_ID))
    expect(revoked.close).toHaveBeenCalledTimes(1)
    expect(deleteFile).toHaveBeenCalledWith(DB_PATH)
    expect(opfsClose).toHaveBeenCalledTimes(1)
    expect(revoked.close.mock.invocationCallOrder[0]).toBeLessThan(
      deleteFile.mock.invocationCallOrder[0]!,
    )
    expect(deleteFile.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[0]!)
    expect(revokeInstallations).toHaveBeenCalledTimes(1)
    expect(fresh.register).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
  })

  it("fails the start and keeps the database when the network cannot list the inbox", async () => {
    const err = new Error("network down")
    const cached = fakeClient({ inboxId: INBOX_ID, fetchInboxState: () => Promise.reject(err) })
    build.mockResolvedValue(cached)
    await expect(createWith(await builtInbox(INBOX_ID))).rejects.toMatchObject({
      code: "messaging.failed",
      cause: err,
    })
    expect(cached.close).toHaveBeenCalledTimes(1)
    expect(deleteFile).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it("deletes the database once the closed client lets go of it", async () => {
    build.mockResolvedValue(fakeClient({ inboxId: INBOX_ID, listed: false }))
    create.mockResolvedValue(fakeClient({ inboxId: INBOX_ID }))
    opfsInit.mockRejectedValueOnce(new Error("pool busy")).mockResolvedValue(undefined)
    const client = await createThroughBackoff(await builtInbox(INBOX_ID))
    expect(opfsInit).toHaveBeenCalledTimes(2)
    expect(opfsClose).toHaveBeenCalledTimes(2)
    expect(deleteFile).toHaveBeenCalledTimes(1)
    expect(client.isFirstInstallation).toBe(true)
  })

  it("never registers over a database it could not delete", async () => {
    build.mockResolvedValue(fakeClient({ inboxId: INBOX_ID, listed: false }))
    opfsInit.mockRejectedValue(new Error("pool busy"))
    await expect(createThroughBackoff(await builtInbox(INBOX_ID))).rejects.toMatchObject({
      code: "messaging.failed",
    })
    expect(opfsInit).toHaveBeenCalledTimes(XMTP_BUILD_RETRY_MS.length + 1)
    expect(create).not.toHaveBeenCalled()
    expectNoCapCheck()
  })

  it("never registers when the database is not at the path it deletes", async () => {
    build.mockResolvedValue(fakeClient({ inboxId: INBOX_ID, listed: false }))
    deleteFile.mockResolvedValue(false)
    await expect(createWith(await builtInbox(INBOX_ID))).rejects.toMatchObject({
      code: "invariant",
    })
    expect(create).not.toHaveBeenCalled()
    expectNoCapCheck()
  })

  it("keeps the database when abandoned during the check", async () => {
    const ac = new AbortController()
    const revoked = fakeClient({
      inboxId: INBOX_ID,
      fetchInboxState: async () => {
        ac.abort()
        return { inboxId: INBOX_ID, installations: [] }
      },
    })
    build.mockResolvedValue(revoked)
    await expect(createWith(await builtInbox(INBOX_ID), MSK, ac.signal)).rejects.toThrow(
      "abandoned",
    )
    expect(revoked.close).toHaveBeenCalledTimes(1)
    expect(deleteFile).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })
})
