import { reportEnv } from "../../../../errors/errorModal"
import { sendErrorReport } from "../../../../errors/shareErrorReport"
import type { BackupFailure } from "../../backupFailure"
import { LeftoverPasskeyError } from "../../backupPasskeyAdd"

/**
 * What names a failure in a bug report: its step and kind, and the error's name and code. Never the
 * message, which can carry account details.
 */
export function failureId({ kind, step, error }: BackupFailure): string {
  const cause = error instanceof LeftoverPasskeyError ? error.cause : error
  const name = cause instanceof Error ? cause.name : typeof cause
  const code = (cause as { code?: unknown } | null | undefined)?.code
  return `${step ?? "state"}/${kind}/${name}${typeof code === "string" ? `:${code}` : ""}`
}

/** Sends the failure's id and the device to the bug reports; whether they took it. */
export function sendFailureReport(failure: BackupFailure): Promise<boolean> {
  const env = reportEnv()
  return sendErrorReport({
    title: "Backup passkey add failed",
    message: failureId(failure),
    context: "backup-passkey",
    ...(env && { env }),
  })
}
