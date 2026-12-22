const SSM_PLACEHOLDER = "REPLACE"

export const FPC_PASSWORD_MAX_LENGTH = 31

export class InvalidFpcPasswordError extends Error {
  constructor(label: string, reason: string) {
    super(`Invalid ${label}: ${reason}`)
    this.name = "InvalidFpcPasswordError"
  }
}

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
  // eslint-disable-next-line no-control-regex
  if (!/^[\x20-\x7e]+$/.test(value)) {
    throw new InvalidFpcPasswordError(label, "must contain only printable ASCII characters")
  }
  return value
}
