import { WalletError } from "@obsidion/core/errors"
import { errorCatalog } from "./errorCatalog"

/**
 * Closed set of failure labels. Error text never reaches the backend: onboarding messages
 * interpolate wire names and account addresses (`Registry resolves <tag>.zk.money to 0x…`), and
 * publishing those would link a plaintext tag to its account — the pairing the on-chain design
 * avoids by storing only the tag hash. A label comes from a code alone, so an error without one is
 * "unknown".
 */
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
  // The sign-in prompt closed without a passkey: a deliberate cancel and a "no passkeys" sheet
  // are counted together, since the wallet cannot tell them apart.
  | "passkey_prompt_closed"
  // Find my passkey by tag, one per terminal outcome (findPasskeyByTag.ts BY_TAG_FAILURE_CODES).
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
  // A backup passkey answered, but its envelope did not open.
  | "backup_envelope_failed"
  // The zkPassport request for a credential failed, or its proof can't be verified on Aztec.
  | "verified_scan_failed"
  | "unknown"

/** How deep a label looks for a contract miss in an error's `cause`. */
const CAUSE_DEPTH = 5

/**
 * The label an error is counted under: a `WalletError`'s from its catalog entry. An error counted
 * as "unknown" that wraps `contract.missing` within five causes, as a move's route read does,
 * counts as `contract_missing`. null when nothing failed, so nothing is counted.
 */
export function failureCode(error: unknown): FailureCode | null {
  const report = error instanceof WalletError ? errorCatalog[error.code].report : "unknown"
  if (report !== "unknown") return report
  let cause = error instanceof Error ? error.cause : undefined
  for (let depth = 0; cause instanceof Error && depth < CAUSE_DEPTH; depth++, cause = cause.cause)
    if (cause instanceof WalletError && cause.code === "contract.missing") return "contract_missing"
  return "unknown"
}

/** Sends `action_failed` for `action` under the error's label, and nothing when the label is null. */
export function actionFailed(
  send: (event: "action_failed", props: { action: string; code: FailureCode }) => void,
  action: string,
  error: unknown,
): void {
  const code = failureCode(error)
  if (code) send("action_failed", { action, code })
}
