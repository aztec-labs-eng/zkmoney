import type { QueryEntry, VerifiedRoutes } from "@obsidion/front-core/headless"
import type { HeldCredential } from "@obsidion/sdk"
import { fmt } from "../fmt"
import copy from "./verified.copy"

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

/** The verified route while the account holds a credential for it, so its tier's limit applies. */
export const selectHeldRoute = (
  standing: CredentialStanding | undefined,
  routes: VerifiedRoutes | null,
): VerifiedRoutes | null => (standing && standing.kind !== "none" ? routes : null)

/**
 * What Settings' ID verification row says of `standing`; `formatDate` writes the day the credential
 * ends, from Unix seconds.
 */
export function selectCredentialDetail(
  standing: CredentialStanding,
  formatDate: (seconds: number) => string,
): string {
  if (standing.kind === "none") return copy.credential.none
  return fmt(copy.credential[standing.kind], { date: formatDate(standing.validUntil) })
}

/** The scan a standing asks for: a first one, or a new one before the credential ends. */
export type CredentialAction = "verify" | "renew"

/** The scan `standing` asks for; none while the credential is valid. */
export function selectCredentialAction(standing: CredentialStanding): CredentialAction | undefined {
  if (standing.kind === "none") return "verify"
  return standing.kind === "renew" ? "renew" : undefined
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
 * no credential covers it.
 */
export function credentialDeadline(credential: Pick<QueryEntry<HeldCredential | null>, "read">) {
  return async (now: number, signal?: AbortSignal) =>
    coveredDeadline(await credential.read(signal), now)
}
