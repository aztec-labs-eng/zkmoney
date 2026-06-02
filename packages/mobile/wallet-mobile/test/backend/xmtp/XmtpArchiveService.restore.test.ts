import { describe, it, expect, vi } from "vitest"

import { XmtpArchiveService, type XmtpArchiveDeps } from "../../../src/backend/xmtp/XmtpArchiveService"
import {
  archiveObjectName,
  sealSidecar,
  sha256OfBase64,
  type SidecarPayload,
} from "../../../src/backend/xmtp/archiveIdentity"

const KEY = new Uint8Array(32).fill(5)
const INBOX = "inbox-1"
const ARCHIVE_B64 = Buffer.from("ARCHIVE-BYTES").toString("base64")

const validSidecar = (): SidecarPayload => ({
  v: 1,
  exportedAtNs: 123,
  complete: true,
  installationId: "inst-src",
  archiveSha256: sha256OfBase64(ARCHIVE_B64),
})

function makeDeps(sidecar: SidecarPayload = validSidecar()) {
  const sealed = sealSidecar(KEY, sidecar)
  const icloud = {
    isICloudAvailable: vi.fn().mockResolvedValue(true),
    stat: vi.fn().mockResolvedValue({ exists: true, sizeBytes: 10 }),
    read: vi.fn(async (_name: string, kind: "archive" | "sidecar") =>
      kind === "sidecar" ? sealed : ARCHIVE_B64,
    ),
    writePair: vi.fn().mockResolvedValue(undefined),
    getDownloadingStatus: vi.fn().mockResolvedValue("current" as const),
    startDownloading: vi.fn().mockResolvedValue(undefined),
  }
  const fileIO = {
    tempArchivePath: () => "/tmp/r.bin",
    readBase64: vi.fn().mockResolvedValue(ARCHIVE_B64),
    writeBase64: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  }
  const xmtp = {
    isReady: vi.fn().mockReturnValue(true),
    installationId: () => "inst-new",
    inboxId: () => INBOX,
    env: () => "dev",
    listConversations: vi.fn().mockResolvedValue([]),
    createArchive: vi.fn().mockResolvedValue(undefined),
    archiveMetadata: vi.fn().mockResolvedValue({ exportedAtNs: 123, elements: ["messages", "consent"] }),
    importArchive: vi.fn().mockResolvedValue(undefined),
  }
  const deps: XmtpArchiveDeps = {
    xmtp,
    icloud,
    fileIO,
    deriveArchiveKey: vi.fn().mockResolvedValue(KEY),
    now: () => 1000,
    delay: async () => {},
  }
  return { deps, xmtp, icloud, fileIO }
}

const yes = () => vi.fn().mockResolvedValue(true)

describe("XmtpArchiveService.restore", () => {
  it("returns not-ready when the client isn't ready", async () => {
    const { deps, xmtp } = makeDeps()
    xmtp.isReady.mockReturnValue(false)
    expect(await new XmtpArchiveService(deps).restore(yes())).toEqual({ status: "not-ready" })
  })

  it("restores on the happy path and imports after confirmation", async () => {
    const { deps, xmtp, fileIO } = makeDeps()
    const confirm = yes()
    const out = await new XmtpArchiveService(deps).restore(confirm)
    expect(out).toEqual({ status: "restored", exportedAtNs: 123, elements: ["messages", "consent"] })
    expect(confirm).toHaveBeenCalledWith({
      exportedAtNs: 123,
      elements: ["messages", "consent"],
      complete: true,
    })
    expect(fileIO.writeBase64).toHaveBeenCalledWith("/tmp/r.bin", ARCHIVE_B64)
    expect(xmtp.importArchive).toHaveBeenCalledWith("/tmp/r.bin", KEY)
    expect(fileIO.remove).toHaveBeenCalledWith("/tmp/r.bin")
  })

  it("does not import when the user declines the confirmation", async () => {
    const { deps, xmtp } = makeDeps()
    const out = await new XmtpArchiveService(deps).restore(vi.fn().mockResolvedValue(false))
    expect(out).toEqual({ status: "cancelled" })
    expect(xmtp.importArchive).not.toHaveBeenCalled()
  })

  it("returns no-backup when nothing exists for this account/env", async () => {
    const { deps, icloud } = makeDeps()
    icloud.stat.mockResolvedValue({ exists: false, sizeBytes: 0 })
    expect(await new XmtpArchiveService(deps).restore(yes())).toEqual({ status: "no-backup" })
  })

  it("returns wrong-network when an archive exists under a different env's name", async () => {
    const { deps, icloud } = makeDeps()
    const prodName = archiveObjectName(KEY, INBOX, "production")
    icloud.stat.mockImplementation(async (name: string) => ({
      exists: name === prodName,
      sizeBytes: 10,
    }))
    expect(await new XmtpArchiveService(deps).restore(yes())).toEqual({ status: "wrong-network" })
  })

  it("returns not-downloaded when iCloud never finishes downloading", async () => {
    const { deps, icloud, xmtp } = makeDeps()
    icloud.getDownloadingStatus.mockResolvedValue("not-downloaded")
    const out = await new XmtpArchiveService(deps).restore(yes())
    expect(out).toEqual({ status: "not-downloaded" })
    expect(icloud.startDownloading).toHaveBeenCalled()
    expect(xmtp.importArchive).not.toHaveBeenCalled()
  })

  it("returns corrupt when the sidecar can't be authenticated", async () => {
    const { deps, icloud } = makeDeps()
    icloud.read.mockImplementation(async (_n: string, kind: "archive" | "sidecar") =>
      kind === "sidecar" ? "tampered-or-wrong-key" : ARCHIVE_B64,
    )
    expect(await new XmtpArchiveService(deps).restore(yes())).toEqual({ status: "corrupt" })
  })

  it("returns corrupt when the archive digest doesn't match the sidecar", async () => {
    const { deps, xmtp } = makeDeps({ ...validSidecar(), archiveSha256: "0".repeat(64) })
    const out = await new XmtpArchiveService(deps).restore(yes())
    expect(out).toEqual({ status: "corrupt" })
    expect(xmtp.importArchive).not.toHaveBeenCalled()
  })
})
