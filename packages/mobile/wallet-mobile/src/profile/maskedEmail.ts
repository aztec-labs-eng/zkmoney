/**
 * Deterministic email masking for the Profile UI.
 * Matches the plan's `first_char + "***@" + domain` rule.
 */
export function maskedEmail(email?: string): string | undefined {
  if (!email) return undefined
  const at = email.indexOf("@")
  if (at <= 0) return email
  const first = email.slice(0, 1)
  const domain = email.slice(at + 1)
  return `${first}***@${domain}`
}
