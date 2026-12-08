import type { HeldCredential } from "@obsidion/sdk"

const DAY_SECONDS = 24 * 60 * 60

/** Under this much time left, in seconds, an authorization is made again. */
export const REAUTHORIZE_SECONDS = 2 * DAY_SECONDS

/** What the account's credential is good for at a moment. */
export type CredentialStanding =
  /** None, or it expired: a verified deposit needs a scan first. */
  | { kind: "none" }
  /**
   * An authorization never outlasts the credential, so one made now would already be due again:
   * the wallet asks for a new scan.
   */
  | { kind: "renew"; validUntil: number }
  | { kind: "valid"; validUntil: number }

/** The credential's standing at `now`, Unix seconds. */
export function selectCredential(
  credential: HeldCredential | null,
  now: number,
): CredentialStanding {
  if (!credential || credential.validUntil <= now) return { kind: "none" }
  const { validUntil } = credential
  return validUntil - now < REAUTHORIZE_SECONDS
    ? { kind: "renew", validUntil }
    : { kind: "valid", validUntil }
}
