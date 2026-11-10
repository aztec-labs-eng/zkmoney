import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { GOOGLE_OIDC_ISSUER, PublicKeyRegistry } from "../../src/email/PublicKeyRegistry.js"

describe("PublicKeyRegistry", () => {
  it("reads OIDC discovery and the JWKS through the injected fetch", async () => {
    const modulus = randomBytes(256)
    modulus[0]! |= 0x80
    const n = modulus.toString("base64url")
    const urls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      urls.push(url)
      const body = url.endsWith("/.well-known/openid-configuration")
        ? { jwks_uri: "https://keys.test/jwks" }
        : { keys: [{ kid: "kid-1", n, e: "AQAB" }] }
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
    }

    const keys = await new PublicKeyRegistry(fetchImpl).getPublicKeysByIssuer(GOOGLE_OIDC_ISSUER)

    expect(keys.map((k) => k.kid)).toEqual(["kid-1"])
    expect(urls).toEqual([
      `${GOOGLE_OIDC_ISSUER}/.well-known/openid-configuration`,
      "https://keys.test/jwks",
    ])
  })
})
