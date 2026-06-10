import { AccountStorage } from "@obsidion/front-core"
import { PasskeyIdentityMapStore } from "./PasskeyIdentityMapStore"

/**
 * Best-effort: bind the current account's passkey credentialId to its usertag
 * and/or L2 address in the synced Keychain map. Never throws — the map is a
 * recovery breadcrumb, and a Keychain failure must not block onboarding or
 * tag flows.
 */
export async function recordPasskeyIdentityMapping(patch: {
  l2Address?: string
  usertag?: string
}): Promise<void> {
  try {
    const webauthnData = await AccountStorage.get().getWebAuthnDataForCurrentAccount()
    if (!webauthnData?.credentialId) return
    await PasskeyIdentityMapStore.get().upsert(webauthnData.credentialId, patch)
  } catch (err) {
    console.warn("[PasskeyIdentityMap] failed to record mapping:", err)
  }
}
