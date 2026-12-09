import { generateKeyPair, publicKeyToJWK } from "./jwt.js"
import crypto from "crypto"

// Generate a single static Apple key pair for testing (like Google does)
const STATIC_APPLE_KEY_PAIR = generateKeyPair()
const STATIC_APPLE_KID = crypto
  .createHash("sha256")
  .update(STATIC_APPLE_KEY_PAIR.publicKey)
  .digest("hex")
  .slice(0, 16)

// Generate static JWKS for Apple
export const STATIC_APPLE_JWK = publicKeyToJWK(STATIC_APPLE_KEY_PAIR.publicKey, STATIC_APPLE_KID)
export const STATIC_APPLE_JWKS = {
  keys: [STATIC_APPLE_JWK],
}
