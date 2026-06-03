/**
 * WalletStateArchiveService — orchestrates a complete, safe backup of the
 * irrecoverable on-device wallet-state layer (contacts, settled transactions,
 * terminal bridge records, account display name) to the user's private iCloud
 * container (Unit 7 / R1, R4, R5, R6, R7, R9, R11, R12).
 *
 * A near-mirror of `XmtpArchiveService`: pure of native dependencies, it talks
 * to injected ports (the `WalletStateSource` reader/merger, the iCloud
 * capability, file IO, key derivation, the per-env restore-decision gate) so it
 * is unit-testable with mocks. Production wiring lives in
 * `walletStateArchiveServiceWiring.ts`.
 *
 * Backup flow: single-flight (R4) -> ready account check -> fresh-device gate
 * (R6) -> source.collect() -> derive key -> env-scoped object name (R11) ->
 * sealBundle + a `complete: true` sidecar -> decideOverwrite recency arm (R5)
 * -> writePair. The bundle is always a full snapshot, so `complete` is always
 * `true` and `decideOverwrite`'s completeness arm is unreachable — any
 * non-`proceed` decision is the recency arm and collapses to `refused-older`.
 *
 * Restore flow: ready account check -> locate the env-scoped object (wrong-
 * network probe) -> ensureDownloaded (bounded poll) -> openSidecar + verify the
 * archive digest (R9) -> openBundle -> R7a account-binding check -> preview the
 * net-new diff -> confirm -> source.merge(). Restore is all-or-nothing: any
 * sha/openBundle/binding failure returns `corrupt` and never partially merges.
 */

import {
  archiveObjectName,
  decideOverwrite,
  openBundle,
  openSidecar,
  sealBundle,
  sealSidecar,
  sha256OfBase64,
  type SidecarPayload,
} from "../xmtp/archiveIdentity"
import type { BackupFileIO, BackupICloud } from "../xmtp/XmtpArchiveService"
import {
  WalletStateBindingError,
  type MergeReport,
  type WalletStateBundle,
  type WalletStateSource,
} from "./WalletStateSource"

export interface WalletStateArchiveDeps {
  source: WalletStateSource
  icloud: BackupICloud
  /**
   * Local file IO. Carried for port parity with `XmtpArchiveService` and
   * provided by the production wiring, but the wallet-state flow never touches a
   * temp file: the bundle is small JSON sealed in-memory and read straight from
   * iCloud, unlike the XMTP archive whose native importer needs a file path.
   */
  fileIO: BackupFileIO
  /** Derive the `"wallet-state"` domain key (32 bytes) from the master secret. */
  deriveStateKey: () => Promise<Uint8Array>
  /**
   * Whether the user has decided the fresh-device restore prompt for this env
   * (restored or declined). Gates the first backup (R6).
   */
  hasDecidedRestore: () => Promise<boolean>
  /** Injectable ms clock (defaults to Date.now) — exportedAtNs = now() * 1e6. */
  now?: () => number
  /** Injectable delay between download-status polls (defaults to setTimeout). */
  delay?: (ms: number) => Promise<void>
}

export type BackupOutcome =
  | { status: "ok"; name: string; exportedAtNs: number }
  | { status: "not-ready" }
  | { status: "in-progress" }
  | { status: "blocked-fresh-device" }
  | { status: "refused-older" }

/** What the restore confirmation screen shows before merging (R7). */
export interface RestorePreview {
  exportedAtNs: number
  /** Net-new rows the merge would insert, per slice. */
  counts: MergeReport
}

export type RestoreOutcome =
  | { status: "restored"; exportedAtNs: number; counts: MergeReport }
  | { status: "not-ready" }
  | { status: "no-backup" }
  | { status: "wrong-network" }
  | { status: "not-downloaded" }
  | { status: "corrupt" }
  | { status: "cancelled" }

const DOWNLOAD_POLLS = 5
const DOWNLOAD_POLL_MS = 500
const PROBE_ENVS = ["testnet", "sandbox", "mainnet"]

export class WalletStateArchiveService {
  private inFlight: Promise<BackupOutcome> | null = null

  constructor(private readonly deps: WalletStateArchiveDeps) {}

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
    const { source, icloud, deriveStateKey, hasDecidedRestore } = this.deps
    const nowMs = this.deps.now ?? Date.now

    const completeAddress = await source.accountAddress()
    if (!completeAddress) return { status: "not-ready" }

    // R6: refuse the first backup on a fresh device until the user has either
    // restored or declined — otherwise an empty fresh device could clobber a
    // real backup before the restore prompt is ever shown.
    if (!(await hasDecidedRestore())) return { status: "blocked-fresh-device" }

    const bundle = await source.collect()
    const key = await deriveStateKey()
    const env = await source.env()
    const name = archiveObjectName(key, completeAddress, env)
    const exportedAtNs = nowMs() * 1_000_000

    const bundleB64 = sealBundle(key, bundle)

    // R5: refuse before writing if we'd clobber a strictly-newer backup. The
    // snapshot is always complete, so `decideOverwrite`'s completeness arm is
    // unreachable here — any non-`proceed` decision is the recency arm.
    const existing = await this.readExistingSidecar(name, key)
    const decision = decideOverwrite(existing, { exportedAtNs, complete: true })
    if (decision !== "proceed") return { status: "refused-older" }

    const sidecar: SidecarPayload = {
      v: 1,
      exportedAtNs,
      complete: true,
      installationId: completeAddress,
      archiveSha256: sha256OfBase64(bundleB64),
    }
    await icloud.writePair(name, bundleB64, sealSidecar(key, sidecar))
    return { status: "ok", name, exportedAtNs }
  }

  /**
   * `null` = no existing object (safe to write); a `SidecarPayload` = an
   * existing object we can evaluate against R5; we never treat an
   * unauthenticatable sidecar as a clobber guard because the bundle is always a
   * full snapshot (recency-only). A torn/forged sidecar simply reads as `null`
   * and the recency comparison falls through to `proceed`, matching the
   * accepted single-device boundary.
   */
  private async readExistingSidecar(
    name: string,
    key: Uint8Array,
  ): Promise<SidecarPayload | null> {
    let exists: boolean
    try {
      exists = (await this.deps.icloud.stat(name)).exists
    } catch {
      // Can't even stat (e.g. iCloud unavailable) — treat as no guardable
      // object; the subsequent writePair surfaces the real iCloud error.
      return null
    }
    if (!exists) return null
    try {
      return openSidecar(key, await this.deps.icloud.read(name, "sidecar"))
    } catch {
      return null
    }
  }

  /**
   * Restore on a recovered device (R7/R7a/R8/R9). Gated on a ready account (the
   * UI disables this until then). Locates the env-scoped object, downloads it if
   * needed, authenticates the sidecar + verifies the bundle digest, runs the
   * R7a binding check, shows a net-new preview via `confirm`, then merges.
   * All-or-nothing: any integrity/binding failure returns `corrupt`.
   */
  async restore(confirm: (preview: RestorePreview) => Promise<boolean>): Promise<RestoreOutcome> {
    const { source, icloud, deriveStateKey } = this.deps

    const completeAddress = await source.accountAddress()
    if (!completeAddress) return { status: "not-ready" }

    const key = await deriveStateKey()
    const env = await source.env()
    const name = archiveObjectName(key, completeAddress, env)

    if (!(await icloud.stat(name)).exists) {
      // Distinguish a backup made on a different L2 network from no backup at
      // all — the env-scoped name would otherwise just read as "not found".
      for (const altEnv of PROBE_ENVS) {
        if (altEnv === env) continue
        if ((await icloud.stat(archiveObjectName(key, completeAddress, altEnv))).exists) {
          return { status: "wrong-network" }
        }
      }
      return { status: "no-backup" }
    }

    if (!(await this.ensureDownloaded(name))) return { status: "not-downloaded" }

    // Authenticate the sidecar and verify it commits this bundle (R9).
    const sidecar = openSidecar(key, await icloud.read(name, "sidecar"))
    if (!sidecar) return { status: "corrupt" }
    const bundleB64 = await icloud.read(name, "archive")
    if (sha256OfBase64(bundleB64) !== sidecar.archiveSha256) return { status: "corrupt" }

    const bundle = openBundle<WalletStateBundle>(key, bundleB64)
    if (!bundle) return { status: "corrupt" }

    // R7a binding check + the net-new preview run read-only. A foreign/null-
    // account bundle throws `WalletStateBindingError` → corrupt (never merged).
    let preview: RestorePreview
    try {
      const counts = await source.previewMerge(bundle)
      preview = { exportedAtNs: bundle.exportedAtNs, counts }
    } catch (err) {
      if (err instanceof WalletStateBindingError) return { status: "corrupt" }
      throw err
    }

    if (!(await confirm(preview))) return { status: "cancelled" }

    try {
      const counts = await source.merge(bundle)
      return { status: "restored", exportedAtNs: bundle.exportedAtNs, counts }
    } catch (err) {
      // A binding check that passed preview but races to fail at merge time is
      // still corrupt, never a partial apply.
      if (err instanceof WalletStateBindingError) return { status: "corrupt" }
      throw err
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
      // object exists) should read as "not yet downloaded" — recoverable,
      // "try again" — never as a misleading terminal outcome like "no backup".
      return false
    }
  }
}
