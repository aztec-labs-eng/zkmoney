import { WalletError } from "@obsidion/core/errors"
import type { PlatformErrors } from "@obsidion/front-core/headless"
import { passkeyLeftover, type BackupFailure } from "./backupFailure"

/**
 * What names a failure in a bug report: its step and kind, the error's name, and the code of the
 * wallet's own errors. Never the message, which can carry account details.
 */
export function failureId({ kind, step, error }: BackupFailure): string {
  const cause = passkeyLeftover(error) ? error.cause : error
  const name = cause instanceof Error ? cause.name : typeof cause
  const code = cause instanceof WalletError ? `:${cause.code}` : ""
  return `${step ?? "state"}/${kind}/${name}${code}`
}

/**
 * Sends the failure's id, the device and the passkey snapshot of the attempt it ended to the bug
 * reports, and none of the error's words; whether they took it.
 */
export const sendFailureReport = (
  errors: Pick<PlatformErrors, "send">,
  failure: BackupFailure,
): Promise<boolean> =>
  errors.send({
    title: "Backup passkey add failed",
    message: failureId(failure),
    context: "backup-passkey",
    passkeyError: failure.error,
  })
