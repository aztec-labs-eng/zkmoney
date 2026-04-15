import { AUTH_TYPE } from "../../utils/types.js"

/**
 * Get the signature offset based on auth type.
 * This determines where in the auth witness the signature data begins.
 */
export const getSigOffset = (authType: AUTH_TYPE) => {
  if (authType === AUTH_TYPE.ECDSA_K256) {
    return 66
  } else if (authType === AUTH_TYPE.ECDSA_R256) {
    return 66 // Same as K256: module_address (1) + signature (64) + padding
  } else if (authType === AUTH_TYPE.WEB_AUTHN) {
    return 360
  } else if (authType === AUTH_TYPE.DEV) {
    return 2
  }
  return 0
}
