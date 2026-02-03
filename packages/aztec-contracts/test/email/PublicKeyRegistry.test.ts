import { describe, it, expect, beforeAll, afterAll } from "vitest"
import path from "path"
import { PublicKey, PublicKeyRegistry } from "../../src/email/PublicKeyRegistry.js"
import {
  loadKeyPairs,
  generateJwks,
  generateJwt,
  KeyPair,
} from "../utils/jwt.js"
import { setupFetchInterceptor, restoreFetch } from "../utils/customizableFetchInterceptor.js"
import { Base64 } from "ox"

describe("PublicKeyRegistry", () => {
  let registry: PublicKeyRegistry
  let keyPairs: KeyPair[]
  let jwks: { keys: any[] }
  let jwt: string

  beforeAll(() => {
    // Load test key pairs
    const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
    keyPairs = loadKeyPairs(keyFilePath)
    jwks = generateJwks(keyPairs)

    // Generate a test JWT
    const now = Math.floor(Date.now() / 1000)
    const jwtPayload = {
      iat: now,
      exp: now + 86400,
      azp: "test-client-id.apps.googleusercontent.com",
      iss: "https://accounts.google.com",
      email_verified: true,
      sub: "123456789",
      aud: "test-app.apps.googleusercontent.com",
      email: "test@example.com",
      nonce: "42",
    }
    jwt = generateJwt(jwtPayload, keyPairs[0])

    // Set up fetch interceptor to mock Google's JWKS endpoint
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
      logRequests: false,
    })

    registry = new PublicKeyRegistry()
  })

  afterAll(() => {
    restoreFetch()
  })

  describe("getPublicKeys", () => {
    it("should return keys with correct limbs array lengths", async () => {
      const keys = await registry.getPublicKeys()
      const firstKey = (keys as PublicKey[])[0]

      // using RSA-2048
      // bnToLimbStrArray splits into 120-bit limbs
      // 2048 / 120 = 17.066666666666666
      // 17 limbs + 1 for the exponent = 18 limbs

      expect(firstKey.limbs.public_key_limbs).toHaveLength(18)
      expect(firstKey.limbs.public_key_redc_limbs).toHaveLength(18)
    })
  })

  describe("getPublicKeyByJwt", () => {
    it("should find public key by JWT kid and return it with jwk_id", async () => {
      const publicKey = await registry.getPublicKeyByJwt(jwt)

      expect(publicKey).toBeDefined()
      expect(publicKey.kid).toBe(keyPairs[0].kid)
      expect(publicKey.n).toBeDefined()
      expect(publicKey.e).toBeDefined()
      expect(publicKey.jwk_id).toBeDefined()
      expect(publicKey.limbs.public_key_limbs).toHaveLength(18)
      expect(publicKey.limbs.public_key_redc_limbs).toHaveLength(18)
    })

    it("should throw error when JWT kid is not found in registry", async () => {
      // Create JWT with non-existent kid
      const invalidJwt = jwt.split(".")
      const header = JSON.parse(Buffer.from(invalidJwt[0], "base64url").toString())
      header.kid = "non-existent-kid"
      const newHeader = Buffer.from(JSON.stringify(header)).toString("base64url")
      const invalidToken = [newHeader, invalidJwt[1], invalidJwt[2]].join(".")

      await expect(registry.getPublicKeyByJwt(invalidToken)).rejects.toThrow(
        "Public key not found for jwt"
      )
    })
  })

  describe("deriveJwkId", () => {
    it("should derive jwk_id from public key components", async () => {
      const keys = await registry.getPublicKeys()
      const firstKey = (keys as PublicKey[])[0]

      // Derive jwk_id from the key's n and e
      const nBytes = Base64.toBytes(firstKey.n)
      const eBytes = Base64.toBytes(firstKey.e)
      const {jwk_id} = await registry.deriveJwkIdandLimbs(nBytes, eBytes)

      expect(jwk_id).toBeDefined()
      expect(typeof jwk_id).toBe("bigint")
    })

    it("should produce different jwk_ids for different inputs", async () => {
      const keys = await registry.getPublicKeys()

      const key1 = (keys as PublicKey[])[0]
      const key2 = (keys as PublicKey[])[1]

      const {jwk_id: jwkId1} = await registry.deriveJwkIdandLimbs(
        Base64.toBytes(key1.n),
        Base64.toBytes(key1.e)
      )
      const {jwk_id: jwkId2} = await registry.deriveJwkIdandLimbs(
        Base64.toBytes(key2.n),
        Base64.toBytes(key2.e)
      )

      expect(jwkId1).not.toBe(jwkId2)
    })
  })

  describe("error handling", () => {
    it("should handle malformed JWT gracefully", async () => {
      const malformedJwt = "not.a.valid.jwt"

      await expect(registry.getPublicKeyByJwt(malformedJwt)).rejects.toThrow()
    })

    it("should handle empty JWT", async () => {
      await expect(registry.getPublicKeyByJwt("")).rejects.toThrow()
    })

    it("should handle fetch errors", async () => {
      // Temporarily replace fetch to simulate error
      const originalFetch = global.fetch
      global.fetch = async () => {
        throw new Error("Network error")
      }

      const tempRegistry = new PublicKeyRegistry()
      await expect(tempRegistry.getPublicKeys()).rejects.toThrow()

      // Restore fetch
      global.fetch = originalFetch
    })
  })
})

describe("PublicKeyRegistry - Real Google API Integration", () => {
  let realRegistry: PublicKeyRegistry

  beforeAll(() => {
    // Ensure fetch is not mocked for these tests
    restoreFetch()
    realRegistry = new PublicKeyRegistry()
  })

  it("should fetch real public keys from Google's JWKS endpoint", async () => {
    const keys = (await realRegistry.getPublicKeys()) as PublicKey[]

    expect(keys).toBeDefined()
    expect(Array.isArray(keys)).toBe(true)
    expect(keys.length).toBeGreaterThan(0)

    // Verify structure matches expected format
    const firstKey = keys[0]
    expect(firstKey).toHaveProperty("kid")
    expect(firstKey).toHaveProperty("n")
    expect(firstKey).toHaveProperty("e")
    expect(firstKey).toHaveProperty("limbs")
    expect(firstKey.limbs.public_key_limbs).toHaveLength(18)
    expect(firstKey.limbs.public_key_redc_limbs).toHaveLength(18)
    expect(firstKey).toHaveProperty("jwk_id")
    expect(typeof firstKey.jwk_id).toBe("bigint")
  })

  it("should derive valid jwk_id from real Google public keys", async () => {
    const keys = await realRegistry.getPublicKeys()
    const firstKey = (keys as PublicKey[])[0]

    const nBytes = Base64.toBytes(firstKey.n)
    const eBytes = Base64.toBytes(firstKey.e)
    const {jwk_id} = await realRegistry.deriveJwkIdandLimbs(nBytes, eBytes)

    expect(jwk_id).toBeDefined()
    expect(typeof jwk_id).toBe("bigint")
    expect(firstKey.limbs.public_key_limbs).toBeDefined()
    expect(firstKey.limbs.public_key_redc_limbs).toBeDefined()
  })
})
