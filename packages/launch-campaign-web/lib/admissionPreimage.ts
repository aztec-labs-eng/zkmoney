import { CAMPAIGN_ADMISSION_PREIMAGE_PREFIX } from "@obsidion/core/constants"

/**
 * What a key's holder personal-signs to prove possession to `POST /api/admission/verify`. Built by
 * the campaign's own sign-in and by the API; the wallet builds the same bytes.
 */
export function admissionVerifyPreimage(address: string, timestamp: number): string {
  return `${CAMPAIGN_ADMISSION_PREIMAGE_PREFIX}${address.toLowerCase()}:${timestamp}`
}
