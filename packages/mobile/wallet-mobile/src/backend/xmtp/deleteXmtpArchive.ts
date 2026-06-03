/**
 * Delete the XMTP iCloud archive on wallet reset (Unit 8 / R15).
 *
 * Deletes the whole `Backups/` directory in the build's iCloud container by
 * path, so it needs NO master secret or inboxId — which means no biometric
 * prompt during reset and no risk of orphaning the archive if the secret is
 * wiped first. Injectable + pure of native imports so it is unit-testable; the
 * production wiring (real iCloud facade) lives in `xmtpArchiveServiceWiring.ts`.
 * Best-effort — returns a status so the caller can warn that an encrypted copy
 * may remain, then proceed with the rest of the reset.
 */

export type DeleteArchiveResult = "deleted" | "icloud-error"

export interface DeleteXmtpArchiveDeps {
  icloudAvailable: () => Promise<boolean>
  deleteAll: () => Promise<void>
}

export async function deleteXmtpArchive(deps: DeleteXmtpArchiveDeps): Promise<DeleteArchiveResult> {
  try {
    if (!(await deps.icloudAvailable())) return "icloud-error"
    await deps.deleteAll()
    return "deleted"
  } catch {
    return "icloud-error"
  }
}
