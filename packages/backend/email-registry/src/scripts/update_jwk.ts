// Update JWK IDs from Google public keys - adds new keys and removes outdated ones
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import { JWKSyncService } from "../services/JWKSyncService.js"
import { placeholder } from "./placeholder.js"
// TODO: This will be replaced by the fee wallet

async function main(): Promise<void> {
  const networkId = process.env.NETWORK_ID || "1"
  const backendUrl = process.env.BACKEND_URL || "http://localhost:3000"

  if (!networkId || !backendUrl) {
    console.error("NetworkId and backendUrl are required")
    console.error("Set NETWORK_ID and BACKEND_URL environment variables")
    process.exit(1)
  }

  // TODO: This will be replaced by the fee wallet, which we will initialize
  const { wallet, adminAccount, contractService } = await placeholder()

  const emailRegistry = new EmailRegistryServer(
    wallet,
    adminAccount,
    networkId,
    contractService,
  )

  const jwkSyncService = new JWKSyncService(emailRegistry)

  try {
    console.log("Updating JWK IDs from Google public keys...")
    await jwkSyncService.syncJwkKeys()
    console.log("✓ JWK IDs updated successfully")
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
