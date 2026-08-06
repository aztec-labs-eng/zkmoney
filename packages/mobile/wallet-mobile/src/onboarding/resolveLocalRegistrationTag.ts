/**
 * nameHash → plaintext tag over local sources only. The Registry stores the one-way wire hash, so
 * an on-chain name can only be adopted as the user's identity when a tag we already hold locally
 * hashes to it. Anything else must route to the recovery surface rather than a guessed identity.
 */

import { matchWireNameHash } from "@obsidion/front-core"
import type { Hex } from "viem"

import { PasskeyIdentityMapStore } from "../platform/passkey/PasskeyIdentityMapStore"
import { UserProfileStorage } from "../profile/UserProfileStorage"

/** First candidate whose wire nameHash matches, in the form that hashed; null when none does. */
export function matchLocalTag(
  nameHash: Hex,
  ensDomain: string,
  candidates: readonly (string | null | undefined)[],
): string | null {
  // Dedup keys on the raw candidate: the matcher tries case-preserved and lowercase forms, so
  // collapsing case here would drop exactly the variant the first attempt exists for.
  const seen = new Set<string>()
  for (const raw of candidates) {
    if (raw == null || seen.has(raw)) continue
    seen.add(raw)
    const tag = matchWireNameHash(raw, ensDomain, nameHash)
    if (tag) return tag
  }
  return null
}

interface LocalTagSources {
  /** The tag the pending record was created under, when one is open. */
  recordTag?: string | null
  /** Profile store keyed by the record's pinned L2 address. */
  profileTag?: () => Promise<string | null>
  /** Every usertag in the synced-Keychain identity map. */
  keychainTags?: () => Promise<string[]>
}

/**
 * Sources are consulted in order and lazily — the record's own tag settles the common case
 * without touching storage. A failing source contributes nothing rather than failing the lookup.
 */
export async function resolveLocalRegistrationTag(
  nameHash: Hex,
  ensDomain: string,
  sources: LocalTagSources,
): Promise<string | null> {
  const fromRecord = matchLocalTag(nameHash, ensDomain, [sources.recordTag])
  if (fromRecord) return fromRecord

  const fromProfile = matchLocalTag(nameHash, ensDomain, [
    await sources.profileTag?.().catch(() => null),
  ])
  if (fromProfile) return fromProfile

  const keychainTags = await sources.keychainTags?.().catch(() => [])
  return matchLocalTag(nameHash, ensDomain, keychainTags ?? [])
}

/** The real device sources, bound to the L2 address the pending record pins. */
export function deviceLocalTagSources(record: {
  tag?: string | null
  l2Address: string
}): LocalTagSources {
  return {
    recordTag: record.tag,
    profileTag: async () => {
      const storage = UserProfileStorage.get(record.l2Address.toLowerCase())
      await storage.load()
      return storage.get().tag ?? null
    },
    keychainTags: async () =>
      Object.values(await PasskeyIdentityMapStore.get().entries()).map((entry) => entry.usertag),
  }
}
