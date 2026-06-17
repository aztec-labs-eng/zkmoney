import { normalizeTag, type TagService } from "@obsidion/front-core"

import { UserProfileStorage } from "./UserProfileStorage"
import type { CurrentWalletIdentity, PersistedUserProfile } from "./types"

type OwnerResolver = Pick<TagService, "resolveOwner">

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
  tagService?: OwnerResolver
  /**
   * Optional offline tag source — the synced-Keychain passkey identity map.
   * Consulted after local profile storage and before the gateway, so a
   * reinstalled app recovers its tag without a network round-trip.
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
  const tag = normalizeTag(args.tag ?? "")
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
  tagService,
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
      // Keychain is a best-effort source — fall through to the gateway.
    }
  }

  if (!tagService) return localIdentity

  try {
    const owner = await tagService.resolveOwner(normalizedAddress)
    const tag = tagFromOwnerResolution(owner)
    if (!tag) return localIdentity

    await saveTagIfChanged(profileStorage, tag)
    return deriveCurrentWalletIdentity({
      l2Address: normalizedAddress,
      tag,
    })
  } catch {
    return localIdentity
  }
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

function tagFromOwnerResolution(
  owner: Awaited<ReturnType<OwnerResolver["resolveOwner"]>>,
): string {
  return owner.tag ? normalizeTag(owner.tag) : ""
}

async function saveTagIfChanged(storage: UserProfileStorage, tag: string): Promise<void> {
  const current: PersistedUserProfile = storage.get()
  if (current.tag === tag) return
  await storage.save({ tag })
}

function normalizeL2Address(l2Address: string): string {
  return l2Address.toLowerCase()
}
