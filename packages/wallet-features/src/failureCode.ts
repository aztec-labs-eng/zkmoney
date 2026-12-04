import { WalletError } from "@obsidion/core/errors"
import { errorCatalog } from "./errorCatalog"

/**
 * Closed set of failure labels. Error text never reaches the backend: onboarding messages
 * interpolate wire names and account addresses (`Registry resolves <tag>.zk.money to 0x…`), and
 * publishing those would link a plaintext tag to its account — the pairing the on-chain design
 * avoids by storing only the tag hash. Matching reads the message; only the label is ever emitted,
 * so a message that matches nothing degrades to "unknown" rather than leaking.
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

/** The wallet's own refusals that are not the policy's, by their stable error names. */
const WALLET_FAILURE_CODES: Record<string, FailureCode> = {
  PasskeyEnvelopeError: "backup_envelope_failed",
}

/** The passkey policy's refusals, by their stable error names. */
const POLICY_REFUSAL_CODES: Record<string, FailureCode> = {
  PhoneRequiredError: "passkey_wrong_device",
  LocalPasskeyRequiredError: "passkey_wrong_device",
  SecurityKeyRequiredError: "passkey_wrong_device",
  DeviceBoundPasskeyError: "passkey_device_bound",
  NoPrfError: "passkey_no_key_material",
  IncompleteCreationError: "passkey_incomplete_creation",
  SecurityKeyNoPrfError: "passkey_no_key_material",
  SingleSaltProviderError: "passkey_no_key_material",
  UnsupportedProviderError: "passkey_unsupported_provider",
  LaptopPasskeyRefusedError: "passkey_unsupported_provider",
  PhoneUnreachableError: "passkey_phone_unreachable",
  RotatedCredentialError: "passkey_no_wallet",
  NoWalletForPasskeyError: "passkey_no_wallet",
  AmbiguousPasskeyError: "passkey_no_wallet",
  PasskeyMismatchError: "passkey_no_wallet",
}

/** Outside text the wallet has no code for yet: a contract that is not deployed or registered. */
const FAILURE_PATTERNS: [RegExp, FailureCode][] = [
  [/not found on-chain|not registered in PXE/, "contract_missing"],
]

/**
 * The label an error is counted under: a passkey refusal's by its name, a `WalletError`'s from its
 * catalog entry, and other text by pattern. null when nothing failed, so nothing is counted.
 */
export function failureCode(error: unknown): FailureCode | null {
  if (error instanceof Error && POLICY_REFUSAL_CODES[error.name]) {
    return POLICY_REFUSAL_CODES[error.name]!
  }
  if (error instanceof Error && WALLET_FAILURE_CODES[error.name]) {
    return WALLET_FAILURE_CODES[error.name]!
  }
  const report = error instanceof WalletError ? errorCatalog[error.code].report : "unknown"
  if (report !== "unknown") return report
  const message = error instanceof Error ? error.message : String(error)
  for (const [pattern, code] of FAILURE_PATTERNS) if (pattern.test(message)) return code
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
