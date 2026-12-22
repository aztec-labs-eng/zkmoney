import { bestEffort } from "@obsidion/core/errors"

export interface DeviceSyncPort {
  readonly installationId?: string | null
  sendSyncRequest(): Promise<void>
  sendSyncArchive(pin: string): Promise<void>
  processSyncArchive(pin?: string): Promise<void>
  syncAllDeviceSyncGroups(): Promise<unknown>
}

export const ARCHIVE_PUBLISH_INTERVAL_MS = 15 * 60_000

export const HISTORY_REFRESH_MS = 5_000

export async function importHistory(port: DeviceSyncPort): Promise<void> {
  await bestEffort(
    "messaging.failed",
    port.syncAllDeviceSyncGroups().then(() => port.processSyncArchive()),
  )
  await bestEffort("messaging.failed", port.sendSyncRequest())
}

export async function publishArchive(port: DeviceSyncPort, now: () => number): Promise<void> {
  await bestEffort("messaging.failed", port.sendSyncArchive(`${archivePinPrefix(port)}${now()}`))
}

function archivePinPrefix(port: DeviceSyncPort): string {
  return `wallet:${port.installationId}:`
}

export async function refreshHistory(port: DeviceSyncPort): Promise<void> {
  await bestEffort("messaging.failed", port.syncAllDeviceSyncGroups())
}
