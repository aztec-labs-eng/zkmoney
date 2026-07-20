import { AccountStorage } from "@obsidion/front-core"
import { PasskeyIdentityMapStore } from "./PasskeyIdentityMapStore"
import { logger } from "@obsidion/front-core"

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
    // Always carry the credential pubkey along: it lets the next login on
    // this credential resolve the pubkey with a single passkey assertion.
    await PasskeyIdentityMapStore.get().upsert(webauthnData.credentialId, {
      ...patch,
      pubkey: webauthnData.pubkey,
    })
  } catch (err) {
    logger.warn("[PasskeyIdentityMap] failed to record mapping:", err)
  }
}
