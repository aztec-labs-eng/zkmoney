/**
 * Storage migration: the passkeys older builds recorded without `nonDiscoverable`. Before it, the
 * only passkeys a sign-up or a backup could leave unstored were from authenticators that never store
 * one, so the saved `prfAaguid` marks each of them, and the device's load flags them once. Remove
 * when no supported build has saved a passkey without the flag.
 */
import { NEVER_STORES_CREDENTIAL_AAGUIDS } from "@obsidion/passkey-web"

/** The saved identity map with every unflagged passkey from such an authenticator flagged, or `map` itself. */
export function flagOlderNonDiscoverable(map: string | null): string | null {
  if (map === null) return map
  let parsed: { entries?: Record<string, { prfAaguid?: unknown; nonDiscoverable?: true }> }
  try {
    parsed = JSON.parse(map) as typeof parsed
  } catch {
    return map
  }
  const entries = parsed?.entries
  if (!entries || typeof entries !== "object") return map
  let changed = false
  for (const entry of Object.values(entries)) {
    if (!entry || entry.nonDiscoverable || typeof entry.prfAaguid !== "string") continue
    if (!NEVER_STORES_CREDENTIAL_AAGUIDS.has(entry.prfAaguid.toLowerCase())) continue
    entry.nonDiscoverable = true
    changed = true
  }
  return changed ? JSON.stringify(parsed) : map
}
