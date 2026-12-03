import type { RouteRefusal } from "@obsidion/front-core/headless"
import { BackupCredentialIdLengthError } from "@obsidion/sdk"
import { actionFailed } from "../../failureCode"
import type { SignupBackupFront } from "./signupFlow"
import type { SignupBackupRefusal } from "./signupTransition"

/** How a sign-up backup's add failed, as its picker shows it. */
export type BackupAddFailure =
  | { kind: "refused"; refused: SignupBackupRefusal }
  | { kind: "refusal"; refusal: RouteRefusal }
  | { kind: "failed"; error: unknown }

/**
 * A backup in the sign-up passkey's own manager, or one whose credential id no backup key can carry,
 * is refused and the picker shows again; any other refusal shows the refusal card. A failure that is
 * neither is reported as the add's.
 */
export function backupAddFailure(
  backup: Pick<SignupBackupFront, "sameManager" | "refusal">,
  fire: Parameters<typeof actionFailed>[0],
  error: unknown,
): BackupAddFailure {
  if (backup.sameManager(error)) return { kind: "refused", refused: "same-manager" }
  const refusal = backup.refusal(error)
  if (refusal) return { kind: "refusal", refusal }
  actionFailed(fire, "add_backup_passkey", error)
  if (error instanceof BackupCredentialIdLengthError)
    return { kind: "refused", refused: "credential-too-long" }
  return { kind: "failed", error }
}
