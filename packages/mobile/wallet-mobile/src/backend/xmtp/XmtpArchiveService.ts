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
  /** Read archive metadata (date + element kinds) without importing (R6). */
  archiveMetadata(localPath: string, key: Uint8Array): Promise<{ exportedAtNs: number; elements: string[] }>
  /** Import the archive into the live installation — additive / idempotent (R8). */
  importArchive(localPath: string, key: Uint8Array): Promise<void>
}

export interface BackupFileIO {
  tempArchivePath(): string
  readBase64(path: string): Promise<string>
  writeBase64(path: string, base64: string): Promise<void>
  remove(path: string): Promise<void>
}

export interface BackupICloud {
  isICloudAvailable(): Promise<boolean>
  stat(name: string): Promise<{ exists: boolean; sizeBytes: number }>
  read(name: string, kind: "archive" | "sidecar"): Promise<string>
  writePair(name: string, archiveB64: string, sidecarB64: string): Promise<void>
  getDownloadingStatus(name: string): Promise<"current" | "not-downloaded">
  startDownloading(name: string): Promise<void>
}

export interface XmtpArchiveDeps {
  xmtp: BackupXmtpPort
  icloud: BackupICloud
  fileIO: BackupFileIO
  deriveArchiveKey: () => Promise<Uint8Array>
  /** Injectable ms clock (defaults to Date.now) — exportedAtNs = now() * 1e6. */
  now?: () => number
  /** Injectable delay between download-status polls (defaults to setTimeout). */
  delay?: (ms: number) => Promise<void>
}

export type BackupOutcome =
  | { status: "ok"; name: string; exportedAtNs: number; complete: boolean }
  | { status: "not-ready" }
  | { status: "in-progress" }
  | { status: "refused-older" }
  | { status: "refused-less-complete" }
  | { status: "refused-unverifiable" }

/** What the restore confirmation screen shows before importing (R6). */
export interface RestorePreview {
  exportedAtNs: number
  elements: string[]
  complete: boolean
}

export type RestoreOutcome =
  | { status: "restored"; exportedAtNs: number; elements: string[] }
  | { status: "not-ready" }
  | { status: "no-backup" }
  | { status: "wrong-network" }
  | { status: "not-downloaded" }
  | { status: "corrupt" }
  | { status: "cancelled" }

const DOWNLOAD_POLLS = 5
const DOWNLOAD_POLL_MS = 500
const PROBE_ENVS = ["dev", "production", "local"]

export class XmtpArchiveService {
  private inFlight: Promise<BackupOutcome> | null = null

  constructor(private readonly deps: XmtpArchiveDeps) {}

  /** Manual backup. A concurrent call on the same device is a no-op (in-progress). */
  async backup(): Promise<BackupOutcome> {
    if (this.inFlight) return { status: "in-progress" }
    // Set inFlight synchronously (defer the work to a microtask) so a concurrent
    // caller can't slip through the gap before runBackup hits its first await.
    const run = Promise.resolve()
      .then(() => this.runBackup())
      .finally(() => {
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
    const existing = await this.readExistingArchive(name, key)
    // An archive that exists but whose sidecar can't be read/authenticated must
    // NOT be clobbered — a prior half-written pair (archive ok, sidecar failed)
    // would otherwise let a partial backup silently overwrite a complete one.
    if (existing === "unverifiable") return { status: "refused-unverifiable" }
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

  /**
   * Three states: `null` = no existing archive (safe to write); a
   * `SidecarPayload` = existing archive we can evaluate against R14;
   * `"unverifiable"` = an archive exists but its sidecar can't be read or
   * authenticated, so we must refuse rather than risk clobbering it.
   */
  private async readExistingArchive(
    name: string,
    key: Uint8Array,
  ): Promise<SidecarPayload | null | "unverifiable"> {
    let exists: boolean
    try {
      exists = (await this.deps.icloud.stat(name)).exists
    } catch {
      // Can't even stat (e.g. iCloud unavailable) — treat as no guardable
      // archive; the subsequent writePair surfaces the real iCloud error.
      return null
    }
    if (!exists) return null
    try {
      return openSidecar(key, await this.deps.icloud.read(name, "sidecar")) ?? "unverifiable"
    } catch {
      return "unverifiable"
    }
  }

  /**
   * Restore on a recovered device (R5/R6/R8). Gated on a ready client (the UI
   * disables this until then). Locates the env-scoped archive, downloads it if
   * needed, authenticates the sidecar + verifies the archive digest, shows a
   * preview via `confirm`, then imports. Import is additive/idempotent.
   */
  async restore(confirm: (preview: RestorePreview) => Promise<boolean>): Promise<RestoreOutcome> {
    const { xmtp, icloud, fileIO, deriveArchiveKey } = this.deps
    if (!xmtp.isReady()) return { status: "not-ready" }
    const inboxId = xmtp.inboxId()
    if (!inboxId) return { status: "not-ready" }

    const key = await deriveArchiveKey()
    const env = xmtp.env()
    const name = archiveObjectName(key, inboxId, env)

    if (!(await icloud.stat(name)).exists) {
      // Distinguish a backup made on a different XMTP network from no backup
      // at all — the env-scoped name would otherwise just read as "not found".
      for (const altEnv of PROBE_ENVS) {
        if (altEnv === env) continue
        if ((await icloud.stat(archiveObjectName(key, inboxId, altEnv))).exists) {
          return { status: "wrong-network" }
        }
      }
      return { status: "no-backup" }
    }

    if (!(await this.ensureDownloaded(name))) return { status: "not-downloaded" }

    // Authenticate the sidecar and verify it commits this archive (R12).
    const sidecar = openSidecar(key, await icloud.read(name, "sidecar"))
    if (!sidecar) return { status: "corrupt" }
    const archiveB64 = await icloud.read(name, "archive")
    if (sha256OfBase64(archiveB64) !== sidecar.archiveSha256) return { status: "corrupt" }

    const tempPath = fileIO.tempArchivePath()
    try {
      await fileIO.writeBase64(tempPath, archiveB64)
      const meta = await xmtp.archiveMetadata(tempPath, key)
      const confirmed = await confirm({
        exportedAtNs: meta.exportedAtNs,
        elements: meta.elements,
        complete: sidecar.complete,
      })
      if (!confirmed) return { status: "cancelled" }
      await xmtp.importArchive(tempPath, key)
      return { status: "restored", exportedAtNs: meta.exportedAtNs, elements: meta.elements }
    } finally {
      await fileIO.remove(tempPath).catch(() => {})
    }
  }

  /** Trigger + bounded-poll an iCloud download. Returns true once `current`. */
  private async ensureDownloaded(name: string): Promise<boolean> {
    const { icloud } = this.deps
    try {
      if ((await icloud.getDownloadingStatus(name)) === "current") return true
      await icloud.startDownloading(name)
      const delay = this.deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
      for (let i = 0; i < DOWNLOAD_POLLS; i++) {
        await delay(DOWNLOAD_POLL_MS)
        if ((await icloud.getDownloadingStatus(name)) === "current") return true
      }
      return false
    } catch {
      // A transient iCloud hiccup mid-download (e.g. getDownloadingStatus
      // throwing not-found/unavailable after stat() already confirmed the
      // archive exists) should read as "not yet downloaded" — recoverable,
      // "try again" — never as a misleading terminal outcome like "no backup".
      return false
    }
  }
}
