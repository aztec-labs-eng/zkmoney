/**
 * Production wiring for XmtpArchiveService (Unit 4).
 *
 * Builds the concrete ports (XMTP client, iCloud capability, file IO, key
 * derivation) from the real singletons and injects them into the pure
 * orchestrator. Kept separate from XmtpArchiveService.ts so the service stays
 * unit-testable without importing react-native-fs / the native iCloud module.
 * This thin glue is validated on-device, not in CI.
 */

import RNFS from "react-native-fs"
import type { Conversation } from "@xmtp/react-native-sdk"
import type { KnownDerivedKeyDomain } from "@obsidion/front-core"
import type { AlphaAuthService } from "@obsidion/sdk"

import { ICloudBackup } from "../../../modules/icloud-backup"
import { MobileAlphaAuthService } from "../../platform/passkey/MobileAlphaAuthService"
import { XmtpClientManager } from "./XmtpClientManager"
import {
  XmtpArchiveService,
  type BackupConversation,
  type BackupXmtpPort,
} from "./XmtpArchiveService"
import { deleteXmtpArchive, type DeleteArchiveResult } from "./deleteXmtpArchive"
import { isConversationActive } from "./conversationActive"
import { createXmtpArchiveNative } from "./xmtpNativeArchive"
import {
  AZTEC_SEND_TRANSFER_TYPE_ID,
  renderSnapshotMarkdown,
  type ArchiveSnapshot,
  type ConversationSnapshot,
  type MessageSnapshot,
} from "./inspectRestoredArchive"

const XMTP_ARCHIVE_DOMAIN: KnownDerivedKeyDomain = "xmtp-archive"

export function createXmtpArchiveService(
  authService: Pick<AlphaAuthService, "getDerivedKey">,
  manager: XmtpClientManager = XmtpClientManager.getInstance(),
): XmtpArchiveService {
  const xmtp: BackupXmtpPort = {
    isReady: () => manager.isReady(),
    installationId: () => manager.installationId,
    inboxId: () => manager.getState().inboxId ?? null,
    env: () => manager.getEnv(),
    async listConversations(): Promise<BackupConversation[]> {
      const convs = await manager.listConversations()
      return convs.map((c: Conversation<any>) => ({
        isActive: () => isConversationActive(c),
        sync: () => c.sync(),
      }))
    },
    async createArchive(localPath: string, key: Uint8Array): Promise<void> {
      const client = manager.getClient()
      if (!client) throw new Error("XMTP client not ready")
      const installationId = manager.installationId
      if (!installationId) throw new Error("XMTP client missing installation id")
      await createXmtpArchiveNative(installationId, localPath, key)
    },
    async archiveMetadata(localPath: string, key: Uint8Array) {
      const client = manager.getClient()
      if (!client) throw new Error("XMTP client not ready")
      const meta = await (
        client as unknown as {
          archiveMetadata: (
            p: string,
            k: Uint8Array,
          ) => Promise<{ exportedAtNs: number; elements: string[] }>
        }
      ).archiveMetadata(localPath, key)
      return { exportedAtNs: meta.exportedAtNs, elements: meta.elements }
    },
    async importArchive(localPath: string, key: Uint8Array) {
      const client = manager.getClient()
      if (!client) throw new Error("XMTP client not ready")
      await (
        client as unknown as { importArchive: (p: string, k: Uint8Array) => Promise<void> }
      ).importArchive(localPath, key)
    },
  }

  const fileIO = {
    tempArchivePath: () => `${RNFS.TemporaryDirectoryPath}/xmtp-archive-${Date.now()}.bin`,
    readBase64: (path: string) => RNFS.readFile(path, "base64"),
    writeBase64: (path: string, base64: string) => RNFS.writeFile(path, base64, "base64"),
    remove: (path: string) => RNFS.unlink(path),
  }

  return new XmtpArchiveService({
    xmtp,
    icloud: ICloudBackup,
    fileIO,
    deriveArchiveKey: () => authService.getDerivedKey(XMTP_ARCHIVE_DOMAIN),
  })
}

let sharedService: XmtpArchiveService | null = null

/**
 * Process-wide XmtpArchiveService. Using a singleton (not a per-component
 * `useMemo`) keeps the service's single-flight guard effective across
 * Settings-screen remounts — a remount must not be able to start a second
 * concurrent backup/restore against the same iCloud container.
 */
export function getXmtpArchiveService(): XmtpArchiveService {
  if (!sharedService) sharedService = createXmtpArchiveService(MobileAlphaAuthService.get())
  return sharedService
}

/**
 * Delete the XMTP iCloud archive on wallet reset (Unit 8 / R15). Wires the real
 * iCloud facade into the injectable `deleteXmtpArchive`. Deletes the whole
 * `Backups/` dir by container path — no master secret/inboxId, so it can run at
 * any point in the reset and never prompts for biometrics. Never throws.
 */
export function deleteXmtpArchiveFromICloud(): Promise<DeleteArchiveResult> {
  return deleteXmtpArchive({
    icloudAvailable: () => ICloudBackup.isICloudAvailable(),
    deleteAll: () => ICloudBackup.deleteAll(),
  })
}

// ── Restore inspection (dev/test only) ──────────────────────────────────────
// Enumerates the live conversations a restore just imported, builds an
// ArchiveSnapshot (the pure shapes from inspectRestoredArchive.ts), renders it
// to Markdown, and logs it to the console so we can inspect the restored
// conversational layer in Metro/Xcode. On-device glue; never runs in a normal
// production build (see `restoreInspectionEnabled`).

/** Decode a message into a bounded, human-readable preview (never throws). */
function previewMessage(msg: {
  contentTypeId: string
  fallback?: string
  content: () => unknown
}): Pick<MessageSnapshot, "preview" | "decodeError"> {
  try {
    const decoded = msg.content()
    if (typeof decoded === "string") return { preview: decoded }
    if (decoded == null) return { preview: msg.fallback ?? "" }
    return { preview: JSON.stringify(decoded) }
  } catch (err) {
    // No registered codec for this type, or a decode failure — fall back to the
    // SDK-provided `fallback` string and record why the rich decode failed.
    return {
      preview: msg.fallback ?? "",
      decodeError: err instanceof Error ? err.message : String(err),
    }
  }
}

function conversationKind(version: unknown): ConversationSnapshot["kind"] {
  const v = String(version ?? "").toLowerCase()
  if (v.includes("dm")) return "dm"
  if (v.includes("group")) return "group"
  return "unknown"
}

/** Build the snapshot from the live client (no network sync of message bodies). */
async function collectRestoreSnapshot(
  manager: XmtpClientManager,
  capturedAtMs: number,
): Promise<ArchiveSnapshot> {
  const convs = await manager.listConversations()
  const conversations: ConversationSnapshot[] = []

  for (const conv of convs) {
    const c = conv as unknown as {
      id: string
      topic: string
      version: unknown
      consentState?: () => Promise<string>
      peerInboxId?: () => Promise<string>
      messages: (opts?: { direction?: string }) => Promise<
        Array<{
          id: string
          sentNs: number
          senderInboxId: string
          contentTypeId: string
          deliveryStatus: unknown
          fallback?: string
          content: () => unknown
        }>
      >
    }

    const active = await isConversationActive(conv)
    let consent = "unknown"
    try {
      consent = (await c.consentState?.()) ?? "unknown"
    } catch {
      consent = "unavailable"
    }
    let peerInboxId: string | null = null
    if (typeof c.peerInboxId === "function") {
      try {
        peerInboxId = (await c.peerInboxId()) ?? null
      } catch {
        peerInboxId = null
      }
    }

    let messages: MessageSnapshot[] = []
    try {
      // Read imported messages straight from the local DB (ASCENDING). We do
      // NOT sync() — restored archives are inactive/read-only and sync throws.
      const raw = await c.messages({ direction: "ASCENDING" })
      messages = raw.map((m) => ({
        id: m.id,
        sentNs: m.sentNs,
        senderInboxId: m.senderInboxId,
        contentTypeId: m.contentTypeId,
        deliveryStatus: String(m.deliveryStatus),
        isTransfer: m.contentTypeId === AZTEC_SEND_TRANSFER_TYPE_ID,
        ...previewMessage(m),
      }))
    } catch (err) {
      console.warn("[XMTP-INSPECT] reading messages failed", { convId: c.id, err })
    }

    conversations.push({
      id: c.id,
      topic: c.topic,
      kind: conversationKind(c.version),
      active,
      consent,
      peerInboxId,
      messages,
    })
  }

  return {
    capturedAtMs,
    env: manager.getEnv(),
    inboxId: manager.getState().inboxId ?? null,
    conversations,
  }
}

/**
 * Capture + log a Markdown snapshot of the just-restored XMTP data so we can
 * inspect the restored conversational layer in the Metro/Xcode console. Caller
 * is responsible for the dev/test gate (`restoreInspectionEnabled`).
 */
export async function logRestoreSnapshot(
  manager: XmtpClientManager = XmtpClientManager.getInstance(),
): Promise<void> {
  const snapshot = await collectRestoreSnapshot(manager, Date.now())
  const markdown = renderSnapshotMarkdown(snapshot)
  const totalMessages = snapshot.conversations.reduce((n, c) => n + c.messages.length, 0)
  console.log(
    `[XMTP-INSPECT] restore snapshot — ${snapshot.conversations.length} conversations, ` +
      `${totalMessages} messages:\n${markdown}`,
  )
}
