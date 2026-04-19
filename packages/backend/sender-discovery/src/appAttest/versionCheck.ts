/**
 * App version parsing and floor comparison for X-App-Version gating (§4.5).
 *
 * The header is used both to recompute clientDataHash_* (version is inside the
 * signed preimage per §C.0) and to enforce MIN_APP_VERSION. See §4.5 for the
 * "signature check before floor check" ordering rationale.
 */

import { VERSION_REGEX } from "./constants.js"

export interface ParsedVersion {
  /** Canonical "major.minor.patch" string — the same bytes that go into the signed preimage. */
  raw: string
  major: number
  minor: number
  patch: number
}

/**
 * Parse a version string. Returns null if malformed.
 * Canonical regex (§C.0): three dot-separated decimal integers, no leading zeros.
 */
export function parseVersion(raw: string): ParsedVersion | null {
  const m = VERSION_REGEX.exec(raw)
  if (!m) return null
  return {
    raw,
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
  }
}

/** Returns -1 / 0 / 1 for a < b / a == b / a > b. */
export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  return 0
}

/**
 * True iff `candidate` is strictly below `floor`. Both must already be parsed
 * (pass in a literal floor string via parseVersion first).
 */
export function isBelowFloor(candidate: ParsedVersion, floor: ParsedVersion): boolean {
  return compareVersions(candidate, floor) < 0
}
