/**
 * Legacy-install reset — deliberately NOT a migration. A pre-cutover install
 * lands in a working oxide identity state on first launch of the cutover
 * build: a matching (shadow-)registration is kept, a mismatched Registry
 * record discards the gateway-era local tag (tag-less → the profile
 * re-enter/verify affordance), and an unregistered account claims a fresh tag
 * through the standard a1 flow. Pre-cutover tags are abandoned by design —
 * no old-nameHash preflight, no squat/conflict handling, and nothing here
 * ever consults the retired ens-gateway.
 */

import { normalizeTag } from "@obsidion/front-core"

import type { ClaimRandomTagResult } from "./claimRandomTag"

export type LegacyInstallResetOutcome =
  /** Registered and the record matches the local tag — nothing to do. */
  | { status: "kept"; tag: string; stale: boolean }
  /**
   * Registered under a DIFFERENT nameHash (or with no local tag): the
   * plaintext behind the Registry record is unrecoverable here, so the
   * gateway-era local tag is discarded and the identity lands tag-less.
   * Zero signup attempts — `userSignup` would revert UserAlreadyExists.
   */
  | { status: "discarded" }
  /** Unregistered — a fresh claim landed and was persisted. */
  | { status: "claimed"; tag: string }
  /** The fresh claim failed; local state untouched, retried next launch. */
  | { status: "failed"; error: unknown }

export interface OwnRegistryUser {
  nameHash: string
  l2Address: string
  rollupVersion: bigint
}

export interface LegacyInstallResetDeps {
  /** `Registry.getUser(ownOxideAccount)`; null when the account is unregistered. */
  readOwnUser(): Promise<OwnRegistryUser | null>
  /** The local form of `candidate` that hashes to `nameHash` (`matchWireNameHash`); null when it isn't ours. */
  matchTag(candidate: string, nameHash: string): string | null
  /** The locally persisted (possibly gateway-era) tag, as stored; null if none. */
  localTag: string | null
  /** The wallet's Aztec L2 address + live rollup version (staleness check only). */
  ownL2Address: string
  currentRollupVersion: bigint
  /** Clear the local tag from BOTH stores (profile store + keychain usertag). */
  discardLocalTag(): Promise<void>
  /**
   * Standard a1 claim (claimRandomTag over the oxide registration). The legacy
   * tag rides along as the preferred candidate purely because the claim flow
   * takes one — if it happens to be free the name survives; if not, the flow
   * retries with fresh random tags. Standard claim semantics, not migration.
   */
  claimFreshTag(preferredTag: string | null): Promise<ClaimRandomTagResult>
  /** Persist a landed claim (profile store + keychain breadcrumbs; overwrites). */
  persistTag(tag: string): Promise<void>
}

export async function runLegacyInstallReset(
  deps: LegacyInstallResetDeps,
): Promise<LegacyInstallResetOutcome> {
  let user: OwnRegistryUser | null
  try {
    user = await deps.readOwnUser()
  } catch (error) {
    // Transport failure — decide nothing on a read we don't have.
    return { status: "failed", error }
  }

  if (user) {
    const matched = deps.localTag ? deps.matchTag(deps.localTag, user.nameHash) : null
    if (matched) {
      // Registered-but-stale (rolled rollupVersion / obsolete l2Address) is
      // informational only: a gasless self-heal doesn't exist (the op
      // allowlist sponsors userSignup only) — sponsored profile mutations
      // are a named follow-up.
      const stale =
        user.rollupVersion !== deps.currentRollupVersion ||
        !eqHex(user.l2Address, deps.ownL2Address)
      return { status: "kept", tag: matched, stale }
    }
    if (deps.localTag) await deps.discardLocalTag()
    return { status: "discarded" }
  }

  try {
    // The matcher wants the stored form; the claim path wants a bare canonical tag.
    const result = await deps.claimFreshTag(
      deps.localTag ? normalizeTag(deps.localTag) || null : null,
    )
    // `already_registered` here means the unregistered read above was stale — retry next launch
    // rather than persisting a tag the claim never produced.
    if (result.status !== "registered" && result.status !== "submitted") {
      return { status: "failed", error: new Error(`fresh-tag claim ${result.status}`) }
    }
    await deps.persistTag(result.tag)
    return { status: "claimed", tag: result.tag }
  } catch (error) {
    return { status: "failed", error }
  }
}

function eqHex(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}
