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
