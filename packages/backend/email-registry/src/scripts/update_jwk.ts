// Manually trigger a JWK sync (Google + Apple) against the OidcKeyRegistry.
import dotenv from "dotenv"
dotenv.config()

import { OidcKeyRegistryServer } from "../services/OidcKeyRegistryServer.js"
import { JWKSyncService } from "../services/JWKSyncService.js"
import { placeholder } from "./placeholder.js"

async function main(): Promise<void> {
  const networkId = process.env.NETWORK_ID || "1"

  const { wallet, adminAccount } = await placeholder()

  const emailRegistry = new OidcKeyRegistryServer(wallet, adminAccount, networkId)

  const networkKey = process.env.NETWORK_KEY ?? networkId
  const jwkSyncService = new JWKSyncService(emailRegistry, networkKey)

  try {
    console.log("Updating JWK IDs from Google public keys...")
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
