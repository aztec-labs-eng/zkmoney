import { WalletError } from "@obsidion/core/errors"
import type { PlatformErrors } from "@obsidion/front-core/headless"
import { passkeyLeftover, type BackupFailure } from "./backupFailure"

export function failureId({ kind, step, error }: BackupFailure): string {
  const cause = passkeyLeftover(error) ? error.cause : error
  const name = cause instanceof Error ? cause.name : typeof cause
  const code = cause instanceof WalletError ? `:${cause.code}` : ""
  return `${step ?? "state"}/${kind}/${name}${code}`
}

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
