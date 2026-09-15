/**
 * Fail-closed validation for the PasswordFPC secret (`FPC_PASSWORD`).
 *
 * `loadSecretsIntoEnv` does NOT catch the Terraform `"REPLACE"` placeholder (the SSM module seeds
 * every key with it), nor an empty/over-long value. Because the password is baked into the
 * deployed contract immutably, a bad value would be permanent — so the deploy process must refuse
 * to proceed on anything invalid rather than silently deploy against a placeholder.
 *
 * The PasswordFPC contract argument is a Noir `str<31>`, so the secret must be at most 31
 * characters. It should be a high-entropy CSPRNG secret (see the IaC parameter description),
 * not a human-memorable password.
 */

/** Terraform `iac/modules/service-secret` seeds every parameter with this sentinel. */
const SSM_PLACEHOLDER = "REPLACE"

/** Max length of the Noir `str<31>` password argument. */
export const FPC_PASSWORD_MAX_LENGTH = 31

export class InvalidFpcPasswordError extends Error {
  constructor(label: string, reason: string) {
    // Never include the offending value in the message — it must not leak into logs.
    super(`Invalid ${label}: ${reason}`)
    this.name = "InvalidFpcPasswordError"
  }
}

/**
 * Returns the validated password or throws {@link InvalidFpcPasswordError}.
 * Reads from `process.env.FPC_PASSWORD` when no explicit value is supplied; `label` names the
 * source env var in errors (the ClaimFPC configure password rides `CLAIM_FPC_PASSWORD`).
 */
export function assertFpcPassword(
  value: string | undefined = process.env.FPC_PASSWORD,
  label = "FPC_PASSWORD",
): string {
  if (value === undefined || value.length === 0) {
    throw new InvalidFpcPasswordError(
      label,
      `missing or empty (set the SSM common/${label} secret)`,
    )
  }
  if (value === SSM_PLACEHOLDER) {
    throw new InvalidFpcPasswordError(
      label,
      `still the Terraform "${SSM_PLACEHOLDER}" placeholder — populate the SSM parameter`,
    )
  }
  if (value.length > FPC_PASSWORD_MAX_LENGTH) {
    throw new InvalidFpcPasswordError(
      label,
      `too long (${value.length} chars; max ${FPC_PASSWORD_MAX_LENGTH} for str<31>)`,
    )
  }
  // The Noir FieldCompressedString packing and the ABI string encoding both assume single-byte
  // (ASCII) characters; reject anything outside that range so the TS-side hash matches in-circuit.
  // eslint-disable-next-line no-control-regex
  if (!/^[\x20-\x7e]+$/.test(value)) {
    throw new InvalidFpcPasswordError(label, "must contain only printable ASCII characters")
  }
  return value
}
