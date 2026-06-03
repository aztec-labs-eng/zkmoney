import { describe, it, expect, vi } from "vitest"

import { deleteXmtpArchive, type DeleteXmtpArchiveDeps } from "../../../src/backend/xmtp/deleteXmtpArchive"
import { archiveObjectName } from "../../../src/backend/xmtp/archiveIdentity"

const KEY = new Uint8Array(32).fill(4)

function makeDeps(over: Partial<DeleteXmtpArchiveDeps> = {}): DeleteXmtpArchiveDeps {
  return {
    readInboxId: vi.fn().mockResolvedValue("inbox-1"),
    env: () => "dev",
    deriveArchiveKey: vi.fn().mockResolvedValue(KEY),
    icloudAvailable: vi.fn().mockResolvedValue(true),
    icloudDelete: vi.fn().mockResolvedValue(undefined),
    ...over,
  }
}

describe("deleteXmtpArchive", () => {
  it("deletes the env-scoped archive name when inbox + iCloud are available", async () => {
    const deps = makeDeps()
    expect(await deleteXmtpArchive(deps)).toBe("deleted")
    expect(deps.icloudDelete).toHaveBeenCalledWith(archiveObjectName(KEY, "inbox-1", "dev"))
  })

  it("skips when there is no cached inbox id (name underivable)", async () => {
    const deps = makeDeps({ readInboxId: vi.fn().mockResolvedValue(null) })
    expect(await deleteXmtpArchive(deps)).toBe("skipped-no-inbox")
    expect(deps.icloudDelete).not.toHaveBeenCalled()
  })

  it("reports icloud-error (no delete) when iCloud is unavailable", async () => {
    const deps = makeDeps({ icloudAvailable: vi.fn().mockResolvedValue(false) })
    expect(await deleteXmtpArchive(deps)).toBe("icloud-error")
    expect(deps.icloudDelete).not.toHaveBeenCalled()
  })

  it("reports icloud-error when delete throws", async () => {
    const deps = makeDeps({ icloudDelete: vi.fn().mockRejectedValue(new Error("boom")) })
    expect(await deleteXmtpArchive(deps)).toBe("icloud-error")
  })
})
