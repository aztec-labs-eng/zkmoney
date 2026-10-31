import type { Write } from "@obsidion/front-core"
import { WebStorageAdapter } from "../storage/WebStorageAdapter"
import {
  NO_SESSION,
  clearCachedMsk,
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
} from "../storage/activeStorage"
import { pageDatabase, stageDeviceKeys } from "../storage/deviceKeys"
import { WebPasskeyIdentityMap } from "./WebPasskeyIdentityMap"

/**
 * Writes the session, so only the active tab runs it: once it has opened its databases, before
 * account consumers mount, including when there is no cached key.
 */
export async function discardIncompatiblePasskeyState(
  rpId: string,
  clearIdentity: (w: Write) => void,
): Promise<void> {
  const identities = new WebPasskeyIdentityMap(new WebStorageAdapter(), rpId)
  const credentialId = getActiveCredentialId()
  const record = credentialId ? await identities.get(credentialId) : undefined
  if (!record || !getActiveStorageId()) {
    await pageDatabase().write(async (w) => {
      stageDeviceKeys(w, NO_SESSION)
      clearIdentity(w)
    })
  } else {
    const cache = readCachedMsk()
    if (
      cache &&
      (cache.credentialId !== credentialId || cache.storageId !== getActiveStorageId())
    ) {
      await clearCachedMsk()
    }
  }
  await identities.discardOtherRps()
}
