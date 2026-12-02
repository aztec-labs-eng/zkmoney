import { WalletError } from "@obsidion/core/errors"
import { RotationFlowError } from "@obsidion/front-core/headless"
import { BackupStepError, LeftoverPasskeyError, type BackupFailure } from "./backupFailure"

/**
 * What names a failure in a bug report: its step and kind, the error's name, and the code of the
 * wallet's own errors. Never the message, which can carry account details.
 */
export function failureId({ kind, step, error }: BackupFailure): string {
  const cause = error instanceof LeftoverPasskeyError ? error.cause : error
  const name = cause instanceof Error ? cause.name : typeof cause
  const code =
    cause instanceof BackupStepError ||
    cause instanceof RotationFlowError ||
    cause instanceof WalletError
      ? `:${cause.code}`
      : ""
  return `${step ?? "state"}/${kind}/${name}${code}`
}

/** The bug report a failure sheet sends: the failure's id, and no error, so none of its words. */
export const failureReport = (failure: BackupFailure) => ({
  title: "Backup passkey add failed",
  message: failureId(failure),
  context: "backup-passkey",
})
