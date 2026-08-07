// Clear an issuer's JWK set on the OidcKeyRegistry contract (generation bump to empty).

import { GOOGLE_OIDC_ISSUER } from "@obsidion/sdk"
import { OidcKeyRegistryServer } from "../services/OidcKeyRegistryServer.js"
import { placeholder } from "./placeholder.js"

async function main(): Promise<void> {
  const jwkId = process.argv[2] || process.env.JWK_ID
  const issuer = process.argv[3] || process.env.OIDC_ISSUER || GOOGLE_OIDC_ISSUER
  const networkId = process.env.NETWORK_ID || "1"

  if (!jwkId || !networkId) {
    console.error("JWK ID and networkId are required")
    console.error("Usage: tsx remove_jwk.ts <JWK_ID> [OIDC_ISSUER]")
    console.error("Or set JWK_ID, OIDC_ISSUER, and NETWORK_ID environment variables")
    process.exit(1)
  }

  const { wallet, adminAccount } = await placeholder()

  const emailRegistry = new OidcKeyRegistryServer(wallet, adminAccount, networkId)

  try {
    console.log(`Checking if JWK ID ${jwkId} is valid for issuer ${issuer}...`)

    const jwkIdFr = BigInt(jwkId)
    const isValid = await emailRegistry.simulatePublicIsValidJwk(jwkIdFr, issuer)

    if (!isValid) {
      console.log("JWK ID is not currently valid in the contract for that issuer")
      process.exit(1)
    }

    console.log("Clearing issuer JWK set on contract...")
    await emailRegistry.removeJWK(jwkIdFr, issuer)

    console.log("Issuer JWK set cleared successfully")
  } catch (error) {
    console.error("Error removing JWK ID:", error)
    process.exit(1)
  }
  process.exit(0)
}

main().catch((error) => {
  console.error("Error:", error)
  process.exit(1)
})
