import { WalletError } from "@obsidion/core/errors"
import { errorCatalog } from "./errorCatalog"

export type FailureCode =
  | "tag_taken"
  | "tag_mismatch"
  | "wallet_locked"
  | "wallet_not_ready"
  | "passkey_no_key_material"
  | "passkey_incomplete_creation"
  | "state_lost"
  | "userop_timeout"
  | "userop_reverted"
  | "registry_mismatch"
  | "key_not_installed"
  | "contract_missing"
  | "user_not_registered"
  | "reservation_lapsed"
  | "deposit_below_minimum"
  | "admission_unreachable"
  | "passkey_wrong_device"
  | "passkey_device_bound"
  | "passkey_no_wallet"
  | "passkey_unsupported_provider"
  | "passkey_phone_unreachable"
  | "passkey_prompt_closed"
  | "bytag_tag_not_found"
  | "bytag_stale_rollup"
  | "bytag_no_key_installed"
  | "bytag_key_unreadable"
  | "bytag_lookup_failed"
  | "bytag_not_reproduced_here"
  | "bytag_different_passkey"
  | "bytag_inconclusive"
  | "bytag_local_copy_wrong_key"
  | "passkey_not_on_device"
  | "passkey_wrong_credential"
  | "registry_unanchored"
  | "passkey_key_mismatch"
  | "backup_envelope_failed"
  | "unknown"

const CAUSE_DEPTH = 5

export function failureCode(error: unknown): FailureCode | null {
  const report = error instanceof WalletError ? errorCatalog[error.code].report : "unknown"
  if (report !== "unknown") return report
  let cause = error instanceof Error ? error.cause : undefined
  for (let depth = 0; cause instanceof Error && depth < CAUSE_DEPTH; depth++, cause = cause.cause)
    if (cause instanceof WalletError && cause.code === "contract.missing") return "contract_missing"
  return "unknown"
}

export function actionFailed(
  send: (event: "action_failed", props: { action: string; code: FailureCode }) => void,
  action: string,
  error: unknown,
): void {
  const code = failureCode(error)
  if (code) send("action_failed", { action, code })
}
