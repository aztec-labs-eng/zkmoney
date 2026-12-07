import type { QueryEntry } from "@obsidion/front-core/headless"
import type { HeldCredential } from "@obsidion/sdk"

const DAY_MS = 24 * 60 * 60_000
const DAY_SECONDS = 24 * 60 * 60

/** Under this much time left, in seconds, a kept verified address is authorized again. */
export const REAUTHORIZE_SECONDS = 2 * DAY_SECONDS

/** What the account's credential is good for at a moment. */
export type CredentialStanding =
  /** None, or it expired: a verified deposit needs a scan first. */
  | { kind: "none" }
  /**
   * It ends before the deadline an authorization made now gets, and an authorization never
   * outlasts the credential: the wallet makes none, and asks for a new scan.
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
  return validUntil < verifiedDeadline(now * 1000)
    ? { kind: "renew", validUntil }
    : { kind: "valid", validUntil }
}

/** Days an authorization lasts past the end of the UTC day it is made on. */
const AUTHORIZED_DAYS = 7

/**
 * The deadline an authorization made at `now` gets, in Unix seconds: the end of the UTC day plus
 * {@link AUTHORIZED_DAYS}, so every account that authorizes on a day shares it.
 */
export function verifiedDeadline(now: number): number {
  return (Math.floor(now / DAY_MS) + 1 + AUTHORIZED_DAYS) * DAY_SECONDS
}

/** The deadline an authorization made at `now` gets, when the credential is valid through it. */
export function coveredDeadline(
  credential: HeldCredential | null,
  now: number,
): number | undefined {
  return selectCredential(credential, Math.floor(now / 1000)).kind === "valid"
    ? verifiedDeadline(now)
    : undefined
}

/**
 * The deadline an authorization made at `now` gets, read from the credential Query; undefined while
 * no credential covers it. `fresh` reads the credential again first, so a value cached before an
 * `issue` settled is not taken for the one it wrote.
 */
export function credentialDeadline(
  credential: Pick<QueryEntry<HeldCredential | null>, "read" | "refresh">,
) {
  return async (now: number, signal?: AbortSignal, fresh?: boolean) => {
    if (fresh) credential.refresh()
    return coveredDeadline(await credential.read(signal), now)
  }
}
