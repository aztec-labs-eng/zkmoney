/**
 * Storage migration: the passkeys older builds recorded without `nonDiscoverable`. Before it, the
 * only passkeys a sign-up or a backup could leave unstored were from authenticators that never store
 * one, so the saved `prfAaguid` marks each of them, and the device's load flags them once. A
 * browser can withhold that id (Chromium reports zeros under `attestation: "none"`), so an entry
 * with no id that is a security key, or that can't sync, is flagged too: listing a passkey that is
 * stored costs bytes, while missing one that isn't loses the account. A synced passkey stays
 * unflagged. Remove when no supported build has saved a passkey without the flag.
 */
import { ZERO_AAGUID } from "@obsidion/core/constants"
import { NEVER_STORES_CREDENTIAL_AAGUIDS } from "@obsidion/passkey-web"

type OlderEntry = {
  prfAaguid?: unknown
  securityKey?: boolean
  backupEligible?: boolean
  nonDiscoverable?: true
}

const mayStoreNothing = ({ prfAaguid, securityKey, backupEligible }: OlderEntry): boolean => {
  if (typeof prfAaguid !== "string" || prfAaguid === ZERO_AAGUID)
    return securityKey === true || backupEligible === false
  return NEVER_STORES_CREDENTIAL_AAGUIDS.has(prfAaguid.toLowerCase())
}

/** The saved identity map with every unflagged passkey that may store nothing flagged, or `map` itself. */
export function flagOlderNonDiscoverable(map: string | null): string | null {
  if (map === null) return map
  let parsed: { entries?: Record<string, OlderEntry> }
  try {
    parsed = JSON.parse(map) as typeof parsed
  } catch {
    return map
  }
  const entries = parsed?.entries
  if (!entries || typeof entries !== "object") return map
  let changed = false
  for (const entry of Object.values(entries)) {
    if (!entry || entry.nonDiscoverable || !mayStoreNothing(entry)) continue
    entry.nonDiscoverable = true
    changed = true
  }
  return changed ? JSON.stringify(parsed) : map
}
