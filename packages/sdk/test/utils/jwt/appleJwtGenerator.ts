import { sha256 } from "@aztec-labs/foundation/crypto/sha256"
import { generateKeyPair, generateJwt, publicKeyToJWK, type KeyPair } from "./jwt.js"
import crypto from "crypto"

function calculateCHash(authorizationCode: string): string {
  const buffer = Buffer.from(authorizationCode)
  const hash = sha256(buffer)
  const leftmost128bits = hash.subarray(0, 16)
  return leftmost128bits.toString("base64url")
}

const STATIC_APPLE_KEY_PAIR = generateKeyPair()
const STATIC_APPLE_KID = crypto
  .createHash("sha256")
  .update(STATIC_APPLE_KEY_PAIR.publicKey)
  .digest("hex")
  .slice(0, 16)
const STATIC_APPLE_KEY: KeyPair = { ...STATIC_APPLE_KEY_PAIR, kid: STATIC_APPLE_KID }

export const STATIC_APPLE_JWK = publicKeyToJWK(STATIC_APPLE_KEY.publicKey, STATIC_APPLE_KID)
export const STATIC_APPLE_JWKS = {
  keys: [STATIC_APPLE_JWK],
}

export function generateAppleSignInFixture(email: string, nonce: string, iat?: number) {
  const authorizationCode = crypto.randomBytes(32).toString("hex")

  const c_hash = calculateCHash(authorizationCode)

  const keyPair = STATIC_APPLE_KEY

  const now = iat ?? Math.floor(Date.now() / 1000)
  const sub = `001157.${crypto.randomBytes(16).toString("hex")}.1137`
  const payload = {
    iss: "https://appleid.apple.com",
    aud: "signin.obsidion.xyz",
    exp: now + 86400,
    iat: now,
    sub: sub,
    nonce: nonce,
    c_hash: c_hash,
    email: email,
    email_verified: true,
    auth_time: now,
    nonce_supported: true,
    real_user_status: 2,
  }

  const jwt = generateJwt(payload, keyPair)

  return {
    fixture: {
      authorizationCode: authorizationCode,
      email: email,
      fullName: {
        familyName: "Test",
        givenName: "User",
        middleName: null,
        namePrefix: null,
        nameSuffix: null,
        nickname: null,
      },
      identityToken: jwt,
      realUserStatus: 2,
      state: null,
      user: sub,
    },
    aud: "signin.obsidion.xyz",
    keyPair,
    jwk: STATIC_APPLE_JWK,
    jwks: STATIC_APPLE_JWKS,
  }
}

export function generateAppleSignInFixtureWithNonce(email: string, nonce: string) {
  return generateAppleSignInFixture(email, nonce)
}
