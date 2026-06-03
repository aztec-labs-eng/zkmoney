/**
 * Delete the XMTP iCloud archive on wallet reset (Unit 8 / R15).
 *
 * Injectable + pure of native imports so it is unit-testable; the production
 * wiring (real AsyncStorage / auth service / iCloud facade) lives in
 * `xmtpArchiveServiceWiring.ts`. The archive name reuses the tested
 * `archiveObjectName`.
 *
 * Ordering matters: this MUST run before `AsyncStorage.clear()` (it needs the
 * cached inboxId) and before the master secret is wiped (it needs the secret to
 * derive the name). Best-effort — returns a status so the caller can warn that
 * an encrypted copy may remain, then proceed with the rest of the reset.
 */

import { archiveObjectName } from "./archiveIdentity"

export type DeleteArchiveResult = "deleted" | "skipped-no-inbox" | "icloud-error"

export interface DeleteXmtpArchiveDeps {
  readInboxId: () => Promise<string | null>
  env: () => string
  deriveArchiveKey: () => Promise<Uint8Array>
  icloudAvailable: () => Promise<boolean>
  icloudDelete: (name: string) => Promise<void>
}

export async function deleteXmtpArchive(deps: DeleteXmtpArchiveDeps): Promise<DeleteArchiveResult> {
  const inboxId = await deps.readInboxId()
  // No cached inboxId (e.g. boot-failure reset where XMTP never initialized) →
  // the name is underivable. Surface this so the caller can warn rather than
  // silently leave an encrypted archive behind.
  if (!inboxId) return "skipped-no-inbox"
  try {
    if (!(await deps.icloudAvailable())) return "icloud-error"
    const key = await deps.deriveArchiveKey()
    // delete is idempotent in the native module (missing object is a no-op).
    await deps.icloudDelete(archiveObjectName(key, inboxId, deps.env()))
    return "deleted"
  } catch {
    return "icloud-error"
  }
}
