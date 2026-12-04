import type { HeldCredential } from "@obsidion/sdk"
import { formatDateLabel } from "../dateLabels"
import { fmt } from "../fmt"
import copy from "./verified.copy"

const DAY_SECONDS = 24 * 60 * 60

/** Under this much time left, in seconds, an authorization is made again. */
export const REAUTHORIZE_SECONDS = 2 * DAY_SECONDS

/** What the account's credential is good for at a moment. */
export type CredentialStanding =
  /** None, or it expired: the Verified account needs a scan. */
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

/** What the Verified account's credential row says of `standing`; `today` is any moment of today. */
export function selectCredentialDetail(standing: CredentialStanding, today: number): string {
  if (standing.kind === "none") return copy.credential.none
  const date = formatDateLabel(standing.validUntil * 1000, today)
  return fmt(copy.credential[standing.kind], { date })
}

/** The label of the credential row's action: the account is asked for a scan unless it is valid. */
export function selectCredentialAction(standing: CredentialStanding): string | undefined {
  return standing.kind === "valid" ? undefined : copy.credential.action[standing.kind]
}
