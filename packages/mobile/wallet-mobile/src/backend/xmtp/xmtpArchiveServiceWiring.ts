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
import AsyncStorage from "@react-native-async-storage/async-storage"
import type { Conversation } from "@xmtp/react-native-sdk"
import type { KnownDerivedKeyDomain } from "@obsidion/front-core"
import type { AlphaAuthService } from "@obsidion/sdk"

import { ICloudBackup } from "../../../modules/icloud-backup"
import { MobileAlphaAuthService } from "../../platform/passkey/MobileAlphaAuthService"
import { XmtpClientManager, STORAGE_KEY_INBOX_ID } from "./XmtpClientManager"
import {
  XmtpArchiveService,
  type BackupConversation,
  type BackupXmtpPort,
} from "./XmtpArchiveService"
import { deleteXmtpArchive, type DeleteArchiveResult } from "./deleteXmtpArchive"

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
        isActive: async () => {
          const fn = (c as unknown as { isActive?: () => boolean | Promise<boolean> }).isActive
          return typeof fn === "function" ? fn.call(c) : true
        },
        sync: () => c.sync(),
      }))
    },
    async createArchive(localPath: string, key: Uint8Array): Promise<void> {
      const client = manager.getClient()
      if (!client) throw new Error("XMTP client not ready")
      await (
        client as unknown as {
          createArchive: (p: string, k: Uint8Array, o: { archiveElements: string[] }) => Promise<void>
        }
      ).createArchive(localPath, key, { archiveElements: ["messages", "consent"] })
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

/**
 * Delete this account's XMTP iCloud archive on wallet reset (Unit 8 / R15).
 * Wires the real singletons into the injectable `deleteXmtpArchive`. Call this
 * from the reset flow BEFORE clearing AsyncStorage (it reads the cached
 * inboxId) and BEFORE wiping the master secret (it derives the name from it).
 * Never throws — returns a status the caller logs.
 */
export function deleteXmtpArchiveFromICloud(): Promise<DeleteArchiveResult> {
  return deleteXmtpArchive({
    readInboxId: () => AsyncStorage.getItem(STORAGE_KEY_INBOX_ID),
    env: () => XmtpClientManager.getInstance().getEnv(),
    deriveArchiveKey: () => MobileAlphaAuthService.get().getDerivedKey(XMTP_ARCHIVE_DOMAIN),
    icloudAvailable: () => ICloudBackup.isICloudAvailable(),
    icloudDelete: (name) => ICloudBackup.delete(name),
  })
}
