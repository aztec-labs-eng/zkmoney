import { WalletError, type ErrorCode } from "@obsidion/core/errors"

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
  | "signin_cancelled"
  | "signin_timeout"
  | "popup_blocked"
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
  | "unknown"

/** The wallet's own refusals that are not the policy's, by their stable error names. */
const WALLET_FAILURE_CODES: Record<string, FailureCode> = {
  PasskeyEnvelopeError: "backup_envelope_failed",
}

/** The coded failures the funnel names, by their `WalletError` codes. */
const ERROR_CODE_FAILURES: Partial<Record<ErrorCode, FailureCode>> = {
  "account.locked": "wallet_locked",
  "onboarding.tagMismatch": "tag_mismatch",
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

const FAILURE_PATTERNS: [RegExp, FailureCode][] = [
  [/is already taken/, "tag_taken"],
  [/sign-in was cancelled/, "signin_cancelled"],
  [/sign-in timed out/, "signin_timeout"],
  [/popup was blocked/, "popup_blocked"],
  [/wallet not ready/, "wallet_not_ready"],
  [/returned no key material/, "passkey_no_key_material"],
  [/state lost|without claim artifacts/, "state_lost"],
  [/not included within/, "userop_timeout"],
  [/reverted on-chain/, "userop_reverted"],
  [/Registry resolves/, "registry_mismatch"],
  [/no r1 key was installed/, "key_not_installed"],
  [/not found on-chain|not registered in PXE/, "contract_missing"],
  [/UserNotFound|User not found/, "user_not_registered"],
  [/reservation (has )?(expired|lapsed)/i, "reservation_lapsed"],
  [/below the (registration )?minimum|minimum deposit/i, "deposit_below_minimum"],
  [/admission (check |verify )?(unreachable|failed)/i, "admission_unreachable"],
]

export function failureCode(error: unknown): FailureCode {
  if (error instanceof Error && POLICY_REFUSAL_CODES[error.name]) {
    return POLICY_REFUSAL_CODES[error.name]!
  }
  if (error instanceof Error && WALLET_FAILURE_CODES[error.name]) {
    return WALLET_FAILURE_CODES[error.name]!
  }
  const coded = error instanceof WalletError ? ERROR_CODE_FAILURES[error.code] : undefined
  if (coded) return coded
  const message = error instanceof Error ? error.message : String(error)
  for (const [pattern, code] of FAILURE_PATTERNS) if (pattern.test(message)) return code
  return "unknown"
}
