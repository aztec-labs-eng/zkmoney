/**
 * Shared utilities for escrow account tests
 */
import path from "path"
import { loadKeyPairs, generateJwks, generateJwt, setupFetchInterceptor } from "../utils"

// ============ Constants ============

export const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"

export const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

export const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"

export const LONG_TIMEOUT = 300_000 // 5 minutes for cross-PXE operations

export const DEFAULT_MINT_AMOUNT = 1000000000000000000000000000n

// ============ JWT Helpers ============

export interface JwtPayload {
  iat: number
  exp: number
  azp: string
  picture: string
  jti: string
  iss: string
  email_verified: boolean
  sub: string
  aud: string
  email: string
  name: string
  family_name: string
  given_name: string
  nonce: string
}

/**
 * Creates a JWT payload with default test values
 */
export const createJwtPayload = (
  email: string = "johnny@obsidion.xyz",
  nonce: string = "42",
  overrides: Partial<JwtPayload> = {},
): JwtPayload => {
  const now = Math.floor(Date.now() / 1000)
  return {
    iat: now,
    exp: now + 86400,
    azp: "123456789-abc123.apps.googleusercontent.com",
    picture: "https://obsidion.xyz/obsidion-logo.png",
    jti: "abcdef123456789abcdef123456789abcdef1234",
    iss: "https://accounts.google.com",
    email_verified: true,
    sub: "123456789",
    aud: GOOGLE_CLIENT_ID,
    email,
    name: "Johnny Silverhand",
    family_name: "Silverhand",
    given_name: "Johnny",
    nonce,
    ...overrides,
  }
}

/**
 * Sets up JWT mocking for tests - loads keypairs, generates JWKS, and intercepts Google certs requests
 * @returns The generated JWT string and cleanup function
 */
export const setupJwtMocking = (jwtPayload: JwtPayload) => {
  const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
  const keyPairs = loadKeyPairs(keyFilePath)
  const jwks = generateJwks(keyPairs)
  const signingKeyPair = keyPairs[0]
  const jwt = generateJwt(jwtPayload, signingKeyPair)

  setupFetchInterceptor({
    shouldIntercept: (url) => url === GOOGLE_CERTS_URL,
    mockResponse: jwks,
    statusCode: 200,
  })

  return { jwt, keyPairs, jwks }
}

/**
 * Generates a second JWT with different email for testing wrong-person claims
 */
export const createSecondJwtPayload = (basePayload: JwtPayload): JwtPayload => ({
  ...basePayload,
  nonce: "69",
  email: "goober@gmail.com",
})
