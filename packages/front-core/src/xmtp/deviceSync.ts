/**
 * Cross-installation history for one XMTP inbox. An MLS installation only holds keys for
 * messages sent after it joined a conversation, so a payment request that reached the laptop
 * never reaches a phone installed later unless another installation hands it over.
 *
 * Two lanes over the XMTP history server:
 *   - `importHistory` on a fresh installation: newest pushed archive first (works with the other
 *     device offline), then a live sync request as the fallback.
 *   - `startArchivePublisher` on every running installation: pushes the inbox's archive on a
 *     cadence so the import lane has something to pick up.
 *
 * Both are best-effort and never throw. Neither works on the `local` env (no history server).
 */

export interface DeviceSyncPort {
  sendSyncRequest(): Promise<void>
  sendSyncArchive(pin: string): Promise<void>
  processSyncArchive(): Promise<void>
  syncAllDeviceSyncGroups(): Promise<unknown>
}

export interface DeviceSyncLogger {
  warn(message: string, ...args: unknown[]): void
}

export const ARCHIVE_PUBLISH_INTERVAL_MS = 15 * 60_000

/**
 * Pull history into a fresh installation. Must run before the inbox driver starts: archived
 * messages are older than anything live, so an advanced cursor would skip them.
 */
export async function importHistory(port: DeviceSyncPort, log: DeviceSyncLogger): Promise<void> {
  try {
    await port.syncAllDeviceSyncGroups()
    await port.processSyncArchive()
  } catch (err) {
    log.warn("[xmtp deviceSync] archive import skipped", err)
  }
  // ponytail: a reply that lands after the driver's first drain hits the cursor race above;
  // regular archive pushes keep this path rare. Fix = driver.resetCursors() after a reply.
  try {
    await port.sendSyncRequest()
  } catch (err) {
    log.warn("[xmtp deviceSync] sync request failed", err)
  }
}

/** Push an archive now and every `intervalMs`; returns the stop function. */
export function startArchivePublisher(
  port: DeviceSyncPort,
  log: DeviceSyncLogger,
  intervalMs = ARCHIVE_PUBLISH_INTERVAL_MS,
): () => void {
  // ponytail: full-history archive each time; add a time window if it grows past what the
  // history server tolerates (RN takes startNs/endNs, browser-sdk does not yet).
  const publish = () =>
    port
      .sendSyncArchive(String(Date.now()))
      .catch((err) => log.warn("[xmtp deviceSync] archive push failed", err))
  void publish()
  const timer = setInterval(publish, intervalMs)
  return () => clearInterval(timer)
}
