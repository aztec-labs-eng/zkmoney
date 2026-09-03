import { normalizeTag } from "@obsidion/front-core"

import { UserProfileStorage } from "./UserProfileStorage"
import type { CurrentWalletIdentity, PersistedUserProfile } from "./types"

interface RecordIdentityTagArgs {
  l2Address: string
  tag: string
  storage?: UserProfileStorage
}

interface LoadArgs {
  l2Address: string | null | undefined
  storage?: UserProfileStorage
}

interface HydrateArgs extends LoadArgs {
  /**
   * Optional offline tag source — the synced-Keychain passkey identity map,
   * consulted after local profile storage. This is the LAST resort: the oxide
   * Registry stores only the one-way nameHash, so no service can reverse an
   * address to its plaintext tag. On a total miss the identity is tag-less and
   * the profile re-enter/verify affordance is the recovery path.
   */
  keychainTagResolver?: (l2Address: string) => Promise<string | null>
}

export function emptyCurrentWalletIdentity(): CurrentWalletIdentity {
  return {
    tag: "",
    handle: "",
    name: "You",
  }
}

export function deriveCurrentWalletIdentity(args: {
  l2Address?: string
  tag?: string | null
}): CurrentWalletIdentity {
  const tag = normalizeTag(args.tag ?? "") ?? ""
  return {
    tag,
    handle: tag ? `@${tag}` : "",
    name: tag ? tag.charAt(0).toUpperCase() + tag.slice(1) : "You",
    l2Address: args.l2Address,
  }
}

export function currentWalletIdentityFromProfile(
  l2Address: string,
  profile: PersistedUserProfile,
): CurrentWalletIdentity {
  const normalizedAddress = normalizeL2Address(l2Address)
  const tag = normalizeTag(profile.tag ?? "")
  if (!tag) {
    return deriveCurrentWalletIdentity({ l2Address: normalizedAddress })
  }
  return deriveCurrentWalletIdentity({
    l2Address: normalizedAddress,
    tag,
  })
}

export async function loadCurrentWalletIdentity({
  l2Address,
  storage,
}: LoadArgs): Promise<CurrentWalletIdentity> {
  if (!l2Address) return emptyCurrentWalletIdentity()

  const normalizedAddress = normalizeL2Address(l2Address)
  const profileStorage = storage ?? UserProfileStorage.get(normalizedAddress)
  const profile = await profileStorage.load()
  return currentWalletIdentityFromProfile(normalizedAddress, profile)
}

export async function hydrateCurrentWalletIdentity({
  l2Address,
  storage,
  keychainTagResolver,
}: HydrateArgs): Promise<CurrentWalletIdentity> {
  if (!l2Address) return emptyCurrentWalletIdentity()

  const normalizedAddress = normalizeL2Address(l2Address)
  const profileStorage = storage ?? UserProfileStorage.get(normalizedAddress)
  const profile = await profileStorage.load()
  const localIdentity = currentWalletIdentityFromProfile(normalizedAddress, profile)

  if (localIdentity.tag) return localIdentity

  if (keychainTagResolver) {
    try {
      const keychainTag = normalizeTag((await keychainTagResolver(normalizedAddress)) ?? "")
      if (keychainTag) {
        await saveTagIfChanged(profileStorage, keychainTag)
        return deriveCurrentWalletIdentity({
          l2Address: normalizedAddress,
          tag: keychainTag,
        })
      }
    } catch {
      // Keychain is a best-effort source — a failure lands the tag-less
      // identity below (re-enter/verify is the recovery path).
    }
  }

  return localIdentity
}

export async function recordCurrentWalletIdentityTag({
  l2Address,
  tag,
  storage,
}: RecordIdentityTagArgs): Promise<CurrentWalletIdentity> {
  const normalizedAddress = normalizeL2Address(l2Address)
  const normalizedTag = normalizeTag(tag)
  if (!normalizedTag) throw new Error("Cannot save an empty current-wallet tag")
  const profileStorage = storage ?? UserProfileStorage.get(normalizedAddress)

  await profileStorage.load()
  await saveTagIfChanged(profileStorage, normalizedTag)

  return deriveCurrentWalletIdentity({
    l2Address: normalizedAddress,
    tag: normalizedTag,
  })
}

async function saveTagIfChanged(storage: UserProfileStorage, tag: string): Promise<void> {
  const current: PersistedUserProfile = storage.get()
  if (current.tag === tag) return
  await storage.save({ tag })
}

function normalizeL2Address(l2Address: string): string {
  return l2Address.toLowerCase()
}
