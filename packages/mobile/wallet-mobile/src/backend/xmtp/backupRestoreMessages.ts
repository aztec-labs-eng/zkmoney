/**
 * User-facing copy for the backup / restore flows (Unit 7 / R4, R9).
 *
 * Pure mapping from service outcomes + iCloud error kinds to {title, body} the
 * settings UI shows in an Alert. Type-only imports keep this free of native
 * deps so it is unit-tested directly. The iCloud error is duck-typed on `kind`
 * (the `ICloudBackupError` shape) to avoid importing the native facade here.
 */

import type { BackupOutcome, RestoreOutcome, RestorePreview } from "./XmtpArchiveService"

export interface UserMessage {
  title: string
  body: string
}

export function describeBackupOutcome(outcome: BackupOutcome): UserMessage {
  switch (outcome.status) {
    case "ok":
      return {
        title: "Backed up",
        body: outcome.complete
          ? "Your conversations were backed up to iCloud."
          : "Backed up to iCloud. Some conversations are still syncing and weren't included yet.",
      }
    case "not-ready":
      return {
        title: "Not ready yet",
        body: "Your messaging is still starting up. Try again in a moment.",
      }
    case "in-progress":
      return { title: "Backing up…", body: "A backup is already in progress." }
    case "refused-older":
      return {
        title: "Already up to date",
        body: "Your iCloud backup is already newer than this device's, so nothing was changed.",
      }
    case "refused-less-complete":
      return {
        title: "Kept the fuller backup",
        body: "iCloud already has a more complete backup, so this one wasn't written.",
      }
    case "refused-unverifiable":
      return {
        title: "Couldn't verify your iCloud backup",
        body: "Your existing iCloud backup couldn't be read, so this device didn't overwrite it (to avoid losing it). Try again in a moment.",
      }
  }
}

export function describeRestoreOutcome(outcome: RestoreOutcome): UserMessage {
  switch (outcome.status) {
    case "restored":
      return {
        title: "Restored",
        body: "Your conversations were restored. Some may be read-only until the other person sends a new message.",
      }
    case "not-ready":
      return {
        title: "Not ready yet",
        body: "Your messaging is still starting up. Try again in a moment.",
      }
    case "no-backup":
      return { title: "No backup found", body: "There's no iCloud backup for this account yet." }
    case "wrong-network":
      return {
        title: "Backup from a different network",
        body: "A backup exists but was made on a different network, so it can't be restored here.",
      }
    case "not-downloaded":
      return {
        title: "Still downloading",
        body: "Your backup is downloading from iCloud. Try again in a moment.",
      }
    case "corrupt":
      return {
        title: "Can't read backup",
        body: "The iCloud backup couldn't be read — it may be incomplete or from another account.",
      }
    case "cancelled":
      return { title: "Restore cancelled", body: "" }
  }
}

/** Map a thrown iCloud error (duck-typed on `kind`) to actionable copy (R9). */
export function describeICloudError(err: unknown): UserMessage {
  const kind = typeof err === "object" && err !== null ? (err as { kind?: string }).kind : undefined
  // The native layer preserves the OS `localizedDescription` (and non-iCloud
  // failures — createArchive, key derivation, file IO — carry their own
  // message). Surface it for the catch-all cases so a failure is diagnosable
  // from the alert alone, not just the logs.
  const detail = err instanceof Error && err.message ? err.message.trim() : undefined
  switch (kind) {
    case "unavailable":
      return {
        title: "iCloud unavailable",
        body: "Sign in to iCloud (Settings → your name → iCloud) and try again.",
      }
    case "not-downloaded":
      return {
        title: "Still downloading",
        body: "Your backup is downloading from iCloud. Try again in a moment.",
      }
    case "quota-full":
      return { title: "iCloud storage full", body: "Free up iCloud space and try again." }
    case "not-found":
      return { title: "No backup found", body: "There's no iCloud backup for this account yet." }
    default:
      return {
        title: "iCloud error",
        body: detail
          ? `Something went wrong talking to iCloud.\n\n${detail}`
          : "Something went wrong talking to iCloud. Please try again.",
      }
  }
}

/** Confirmation body shown before importing (R6). */
export function describeRestorePreview(preview: RestorePreview): string {
  const hasMessages = preview.elements.includes("messages")
  const hasConsent = preview.elements.includes("consent")
  const what =
    hasMessages && hasConsent
      ? "messages and contacts"
      : hasMessages
        ? "messages"
        : hasConsent
          ? "contacts"
          : "data"
  const when = new Date(Math.floor(preview.exportedAtNs / 1_000_000)).toLocaleString()
  const partial = preview.complete ? "" : " This backup may be partial."
  return `Restore your ${what} from ${when}?${partial}`
}
