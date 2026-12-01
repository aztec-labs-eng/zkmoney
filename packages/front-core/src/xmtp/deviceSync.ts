/**
 * Cross-installation history for one XMTP inbox. An MLS installation only holds keys for
 * messages sent after it joined a conversation, so a payment request that reached the laptop
 * never reaches a phone installed later unless another installation hands it over.
 *
 * History exchange over the XMTP history server:
 *   - `importHistory` on a fresh installation: newest accessible archive first, then a live sync
 *     request as the fallback. A brand-new installation needs an existing device online to share
 *     the archive keys.
 *   - `publishArchive` on every running installation: pushes the inbox's archive, which a Task
 *     runs on a cadence so the import lane has something to pick up.
 *
 *   - `refreshHistory` syncs the device sync groups, which a Task runs on a cadence to bring in
 *     late replies.
 *
 * These are best-effort and never throw. The `local` env has no history server.
 */

export interface DeviceSyncPort {
  readonly installationId?: string | null
  sendSyncRequest(): Promise<void>
  sendSyncArchive(pin: string): Promise<void>
  processSyncArchive(pin?: string): Promise<void>
  syncAllDeviceSyncGroups(): Promise<unknown>
}

export interface DeviceSyncLogger {
  warn(message: string, ...args: unknown[]): void
}

export const ARCHIVE_PUBLISH_INTERVAL_MS = 15 * 60_000

/** How often the device sync groups are synced while the inbox runs. */
export const HISTORY_REFRESH_MS = 5_000

/**
 * Pull history into a fresh installation. Run it before the inbox driver starts: archived messages
 * are older than anything live, so an advanced cursor would skip them. An import that lands after
 * the driver started needs the driver's `requestHistoryReplay`.
 */
export async function importHistory(port: DeviceSyncPort, log: DeviceSyncLogger): Promise<void> {
  try {
    await port.syncAllDeviceSyncGroups()
    await port.processSyncArchive()
  } catch (err) {
    log.warn("[xmtp deviceSync] archive import skipped", err)
  }
  // This only sends the request. refreshHistory brings in replies that arrive later.
  try {
    await port.sendSyncRequest()
  } catch (err) {
    log.warn("[xmtp deviceSync] sync request failed", err)
  }
}

/** Push an archive, pinned with the installation and `now()`, the wall time in ms epoch. */
export function publishArchive(
  port: DeviceSyncPort,
  log: DeviceSyncLogger,
  now: () => number,
): Promise<void> {
  // ponytail: full-history archive each time; add a time window if it grows past what the
  // history server tolerates (browser-sdk takes no startNs/endNs yet).
  return port
    .sendSyncArchive(`${archivePinPrefix(port)}${now()}`)
    .catch((err) => log.warn("[xmtp deviceSync] archive push failed", err))
}

// Each publication's pin names the installation that sent it.
function archivePinPrefix(port: DeviceSyncPort): string {
  return `wallet:${port.installationId}:`
}

/**
 * Sync the device sync groups, which brings in replies to this installation's sync request that
 * arrive late. No archive listing: the browser SDK's (listAvailableArchives) panics in wasm on
 * every call, as its archive timestamps exceed what a JavaScript number holds (xmtp/libxmtp,
 * bindings/wasm/src/device_sync.rs).
 */
export async function refreshHistory(port: DeviceSyncPort, log: DeviceSyncLogger): Promise<void> {
  try {
    await port.syncAllDeviceSyncGroups()
  } catch (err) {
    log.warn("[xmtp deviceSync] history refresh failed", err)
  }
}
