/**
 * XmtpArchiveService — orchestrates a complete, safe backup of the XMTP
 * conversational layer (Unit 4 / R2, R12, R13, R14).
 *
 * Pure of native dependencies: it talks to injected ports (XMTP client, iCloud
 * capability, file IO, key derivation) so it is unit-testable with mocks. The
 * production wiring lives in `xmtpArchiveServiceWiring.ts`.
 *
 * Flow: sync active conversations (R13) -> derive key -> read+authenticate the
 * existing sidecar -> R14 clobber decision (refuse before the expensive archive
 * write) -> createArchive(messages+consent) -> writePair(archive + sidecar).
 * Single-flight per device; cross-device clobber is an accepted PoC boundary.
 */

import {
  archiveObjectName,
  decideOverwrite,
  openSidecar,
  sealSidecar,
  sha256OfBase64,
  type SidecarPayload,
} from "./archiveIdentity"

export interface BackupConversation {
  isActive(): Promise<boolean>
  sync(): Promise<void>
}

export interface BackupXmtpPort {
  isReady(): boolean
  installationId(): string | null
  inboxId(): string | null
  env(): string
  listConversations(): Promise<BackupConversation[]>
  /** Write the encrypted archive (messages + consent) to a local file path. */
  createArchive(localPath: string, key: Uint8Array): Promise<void>
}

export interface BackupFileIO {
  tempArchivePath(): string
  readBase64(path: string): Promise<string>
  remove(path: string): Promise<void>
}

export interface BackupICloud {
  isICloudAvailable(): Promise<boolean>
  stat(name: string): Promise<{ exists: boolean; sizeBytes: number }>
  read(name: string, kind: "archive" | "sidecar"): Promise<string>
  writePair(name: string, archiveB64: string, sidecarB64: string): Promise<void>
}

export interface XmtpArchiveDeps {
  xmtp: BackupXmtpPort
  icloud: BackupICloud
  fileIO: BackupFileIO
  deriveArchiveKey: () => Promise<Uint8Array>
  /** Injectable ms clock (defaults to Date.now) — exportedAtNs = now() * 1e6. */
  now?: () => number
}

export type BackupOutcome =
  | { status: "ok"; name: string; exportedAtNs: number; complete: boolean }
  | { status: "not-ready" }
  | { status: "in-progress" }
  | { status: "refused-older" }
  | { status: "refused-less-complete" }

export class XmtpArchiveService {
  private inFlight: Promise<BackupOutcome> | null = null

  constructor(private readonly deps: XmtpArchiveDeps) {}

  /** Manual backup. A concurrent call on the same device is a no-op (in-progress). */
  async backup(): Promise<BackupOutcome> {
    if (this.inFlight) return { status: "in-progress" }
    const run = this.runBackup().finally(() => {
      this.inFlight = null
    })
    this.inFlight = run
    return run
  }

  private async runBackup(): Promise<BackupOutcome> {
    const { xmtp, icloud, fileIO, deriveArchiveKey } = this.deps
    const nowMs = this.deps.now ?? Date.now

    if (!xmtp.isReady()) return { status: "not-ready" }
    const inboxId = xmtp.inboxId()
    if (!inboxId) return { status: "not-ready" }

    // R13: body-sync active conversations. `complete` is false if any
    // conversation is inactive (cannot be synced — see R7a) or fails to sync.
    const conversations = await xmtp.listConversations()
    let inactive = 0
    let syncFailed = false
    for (const c of conversations) {
      if (!(await c.isActive())) {
        inactive += 1
        continue
      }
      try {
        await c.sync()
      } catch {
        syncFailed = true
      }
    }
    const complete = inactive === 0 && !syncFailed

    const key = await deriveArchiveKey()
    const name = archiveObjectName(key, inboxId, xmtp.env())
    const exportedAtNs = nowMs() * 1_000_000

    // R14: refuse before the expensive createArchive if we'd clobber a
    // newer/more-complete archive. (TOCTOU vs another device is accepted.)
    const existing = await this.readExistingSidecar(name, key)
    const decision = decideOverwrite(existing, { exportedAtNs, complete })
    if (decision !== "proceed") return { status: decision }

    let archiveB64: string
    const tempPath = fileIO.tempArchivePath()
    try {
      await xmtp.createArchive(tempPath, key)
      archiveB64 = await fileIO.readBase64(tempPath)
    } finally {
      await fileIO.remove(tempPath).catch(() => {})
    }

    const sidecar: SidecarPayload = {
      v: 1,
      exportedAtNs,
      complete,
      installationId: xmtp.installationId(),
      archiveSha256: sha256OfBase64(archiveB64),
    }
    await icloud.writePair(name, archiveB64, sealSidecar(key, sidecar))
    return { status: "ok", name, exportedAtNs, complete }
  }

  private async readExistingSidecar(name: string, key: Uint8Array): Promise<SidecarPayload | null> {
    try {
      if (!(await this.deps.icloud.stat(name)).exists) return null
      return openSidecar(key, await this.deps.icloud.read(name, "sidecar"))
    } catch {
      // A missing/unreadable sidecar means "no usable existing archive to guard".
      return null
    }
  }
}
