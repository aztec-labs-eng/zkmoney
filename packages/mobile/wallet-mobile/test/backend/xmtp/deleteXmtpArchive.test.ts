import { describe, it, expect, vi } from "vitest"

import { deleteXmtpArchive, type DeleteXmtpArchiveDeps } from "../../../src/backend/xmtp/deleteXmtpArchive"

function makeDeps(over: Partial<DeleteXmtpArchiveDeps> = {}): DeleteXmtpArchiveDeps {
  return {
    icloudAvailable: vi.fn().mockResolvedValue(true),
    deleteAll: vi.fn().mockResolvedValue(undefined),
    ...over,
  }
}

describe("deleteXmtpArchive", () => {
  it("deletes the backup directory when iCloud is available", async () => {
    const deps = makeDeps()
    expect(await deleteXmtpArchive(deps)).toBe("deleted")
    expect(deps.deleteAll).toHaveBeenCalledOnce()
  })

  it("reports icloud-error (no delete) when iCloud is unavailable", async () => {
    const deps = makeDeps({ icloudAvailable: vi.fn().mockResolvedValue(false) })
    expect(await deleteXmtpArchive(deps)).toBe("icloud-error")
    expect(deps.deleteAll).not.toHaveBeenCalled()
  })

  it("reports icloud-error when deletion throws", async () => {
    const deps = makeDeps({ deleteAll: vi.fn().mockRejectedValue(new Error("boom")) })
    expect(await deleteXmtpArchive(deps)).toBe("icloud-error")
  })

  it("needs no key derivation (path-based delete — reset-orphan/Face-ID fix)", () => {
    // Regression guard: the deps surface is intentionally just availability +
    // deleteAll, with no readInboxId/deriveArchiveKey, so reset never prompts
    // for biometrics and can't orphan the archive.
    expect(Object.keys(makeDeps()).sort()).toEqual(["deleteAll", "icloudAvailable"])
  })
})
