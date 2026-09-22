import { CAMPAIGN_TAG_CLAIMED_PREIMAGE_PREFIX } from "@obsidion/core/constants"

/**
 * What a key's holder personal-signs to tell `POST /api/registration/claimed` their reserved tag
 * was claimed. Built by the API to verify; the wallet builds the same bytes after its claim lands.
 */
export function tagClaimedPreimage(address: string, handle: string, timestamp: number): string {
  return `${CAMPAIGN_TAG_CLAIMED_PREIMAGE_PREFIX}${address.toLowerCase()}:${handle.toLowerCase()}:${timestamp}`
}
