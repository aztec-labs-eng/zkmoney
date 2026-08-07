// Sync JWK IDs for SUPPORTED_OIDC_ISSUERS — adds new keys and removes outdated ones
import dotenv from "dotenv"
dotenv.config()

import { OidcKeyRegistryServer } from "../services/OidcKeyRegistryServer.js"
import { JWKSyncService } from "../services/JWKSyncService.js"
import { placeholder } from "./placeholder.js"

async function main(): Promise<void> {
  const networkId = process.env.NETWORK_ID || "1"

  if (!networkId) {
    console.error("NetworkId is required")
    console.error("Set NETWORK_ID environment variable")
    process.exit(1)
  }

  const { wallet, adminAccount } = await placeholder()

  const emailRegistry = new OidcKeyRegistryServer(
    wallet,
    adminAccount,
    networkId,
  )

  const jwkSyncService = new JWKSyncService(emailRegistry)

  try {
    console.log("Updating JWK IDs from supported OIDC issuers...")
    await jwkSyncService.syncJwkKeys()
    console.log("JWK IDs updated successfully")
  } catch (error) {
    console.error("Error updating JWK IDs:", error)
    process.exit(1)
  }
  process.exit(0)
}

main().catch((error) => {
  console.error("Error:", error)
  process.exit(1)
})
