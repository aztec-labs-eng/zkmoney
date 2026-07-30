import { AccountStorage } from "@obsidion/front-core"
import { PasskeyIdentityMapStore } from "../platform/passkey/PasskeyIdentityMapStore"

/**
 * Tag from the synced Keychain map: direct reverse-lookup by address, else the migrated-account
 * heal — rebind the active credential's own entry to `addr`. `isStale` is consulted after the
 * async reads; when it reports the caller stale (account switched mid-flight), abort before the
 * rebind write so the old address can't be paired with the new account's credential.
 */
export async function resolveKeychainTag(
  addr: string,
  isStale?: () => boolean,
): Promise<string | null> {
  const map = PasskeyIdentityMapStore.get()
  const direct = await map.findByL2Address(addr)
  if (direct?.usertag) return direct.usertag
  const credentialId = (await AccountStorage.get().getWebAuthnDataForCurrentAccount())?.credentialId
  if (isStale?.()) return null
  return map.rebindUsertagToAddress(addr, credentialId)
}
