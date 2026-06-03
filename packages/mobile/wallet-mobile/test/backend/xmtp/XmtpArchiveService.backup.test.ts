import { describe, it, expect, vi } from "vitest"

import {
  XmtpArchiveService,
  type BackupConversation,
  type XmtpArchiveDeps,
} from "../../../src/backend/xmtp/XmtpArchiveService"
import { sealSidecar, type SidecarPayload } from "../../../src/backend/xmtp/archiveIdentity"

const KEY = new Uint8Array(32).fill(3)

const activeConv = (): BackupConversation => ({
  isActive: async () => true,
  sync: vi.fn().mockResolvedValue(undefined),
})
const inactiveConv = (): BackupConversation => ({
  isActive: async () => false,
  sync: vi.fn().mockResolvedValue(undefined),
})

const sidecar = (exportedAtNs: number, complete: boolean): SidecarPayload => ({
  v: 1,
  exportedAtNs,
  complete,
  installationId: "other-device",
  archiveSha256: "deadbeef",
})

function makeDeps(opts: { conversations?: BackupConversation[]; existing?: SidecarPayload } = {}) {
  const conversations = opts.conversations ?? [activeConv()]
  const existing = opts.existing ?? null
  const icloud = {
    isICloudAvailable: vi.fn().mockResolvedValue(true),
    stat: vi.fn().mockResolvedValue({ exists: existing !== null, sizeBytes: existing ? 10 : 0 }),
    read: vi.fn().mockResolvedValue(existing ? sealSidecar(KEY, existing) : ""),
    writePair: vi.fn().mockResolvedValue(undefined),
    getDownloadingStatus: vi.fn().mockResolvedValue("current" as const),
    startDownloading: vi.fn().mockResolvedValue(undefined),
  }
  const fileIO = {
    tempArchivePath: () => "/tmp/a.bin",
    readBase64: vi.fn().mockResolvedValue(Buffer.from("ARCHIVE-BYTES").toString("base64")),
    writeBase64: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  }
  const xmtp = {
    isReady: vi.fn().mockReturnValue(true),
    installationId: () => "inst-1",
    inboxId: () => "inbox-1",
    env: () => "dev",
    listConversations: vi.fn().mockResolvedValue(conversations),
    createArchive: vi.fn().mockResolvedValue(undefined),
    archiveMetadata: vi.fn().mockResolvedValue({ exportedAtNs: 1, elements: ["messages", "consent"] }),
    importArchive: vi.fn().mockResolvedValue(undefined),
  }
  const deps: XmtpArchiveDeps = {
    xmtp,
    icloud,
    fileIO,
    deriveArchiveKey: vi.fn().mockResolvedValue(KEY),
    now: () => 1000,
  }
  return { deps, xmtp, icloud, fileIO }
}

describe("XmtpArchiveService.backup", () => {
  it("returns not-ready when the client isn't ready", async () => {
    const { deps, xmtp } = makeDeps()
    xmtp.isReady.mockReturnValue(false)
    expect(await new XmtpArchiveService(deps).backup()).toEqual({ status: "not-ready" })
  })

  it("writes the archive + sidecar pair on the happy path (complete)", async () => {
    const { deps, xmtp, icloud, fileIO } = makeDeps()
    const out = await new XmtpArchiveService(deps).backup()
    expect(out).toMatchObject({ status: "ok", complete: true, name: expect.any(String) })
    expect(xmtp.createArchive).toHaveBeenCalledWith("/tmp/a.bin", KEY)
    expect(icloud.writePair).toHaveBeenCalledOnce()
    expect(fileIO.remove).toHaveBeenCalledWith("/tmp/a.bin")
  })

  it("marks complete=false when a conversation is inactive", async () => {
    const { deps } = makeDeps({ conversations: [activeConv(), inactiveConv()] })
    expect(await new XmtpArchiveService(deps).backup()).toMatchObject({
      status: "ok",
      complete: false,
    })
  })

  it("marks complete=false (but still backs up) when an active conversation fails to sync", async () => {
    const failingConv: BackupConversation = {
      isActive: async () => true,
      sync: vi.fn().mockRejectedValue(new Error("sync boom")),
    }
    const { deps, icloud } = makeDeps({ conversations: [failingConv] })
    expect(await new XmtpArchiveService(deps).backup()).toMatchObject({
      status: "ok",
      complete: false,
    })
    // A partial backup still writes — it's better than none when nothing
    // newer/more-complete already exists to refuse against.
    expect(icloud.writePair).toHaveBeenCalledOnce()
  })

  it("refuses (before archiving) to overwrite a newer archive", async () => {
    const { deps, xmtp, icloud } = makeDeps({ existing: sidecar(1000 * 1_000_000 + 1, true) })
    expect(await new XmtpArchiveService(deps).backup()).toEqual({ status: "refused-older" })
    expect(xmtp.createArchive).not.toHaveBeenCalled()
    expect(icloud.writePair).not.toHaveBeenCalled()
  })

  it("refuses to replace a complete archive with an incomplete one", async () => {
    const { deps, icloud } = makeDeps({ conversations: [inactiveConv()], existing: sidecar(1, true) })
    expect(await new XmtpArchiveService(deps).backup()).toEqual({ status: "refused-less-complete" })
    expect(icloud.writePair).not.toHaveBeenCalled()
  })

  it("refuses (without archiving) when an existing archive's sidecar can't be authenticated", async () => {
    // A prior half-written pair — archive landed, sidecar write failed — would
    // otherwise let a fresh partial backup silently clobber a complete one.
    const { deps, xmtp, icloud } = makeDeps()
    icloud.stat.mockResolvedValue({ exists: true, sizeBytes: 10 })
    icloud.read.mockResolvedValue("not-a-valid-sealed-sidecar")
    expect(await new XmtpArchiveService(deps).backup()).toEqual({ status: "refused-unverifiable" })
    expect(xmtp.createArchive).not.toHaveBeenCalled()
    expect(icloud.writePair).not.toHaveBeenCalled()
  })

  it("overwrites its own older archive when newer and equally complete", async () => {
    const { deps, icloud } = makeDeps({ existing: sidecar(1, true) })
    expect(await new XmtpArchiveService(deps).backup()).toMatchObject({ status: "ok" })
    expect(icloud.writePair).toHaveBeenCalledOnce()
  })

  it("is single-flight — a concurrent call returns in-progress", async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const { deps, icloud } = makeDeps()
    icloud.writePair.mockImplementation(async () => {
      await gate
    })
    const svc = new XmtpArchiveService(deps)
    const first = svc.backup()
    expect(await svc.backup()).toEqual({ status: "in-progress" })
    release()
    expect(await first).toMatchObject({ status: "ok" })
  })

  it("propagates a typed iCloud error", async () => {
    const { deps, icloud } = makeDeps()
    icloud.writePair.mockRejectedValue(Object.assign(new Error("no icloud"), { kind: "unavailable" }))
    await expect(new XmtpArchiveService(deps).backup()).rejects.toMatchObject({ kind: "unavailable" })
  })
})
