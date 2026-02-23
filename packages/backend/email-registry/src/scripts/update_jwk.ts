// Update JWK IDs from Google public keys - adds new keys and removes outdated ones
import dotenv from "dotenv"
dotenv.config()

import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import type { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import { JWKSyncService } from "../services/JWKSyncService.js"
import { placeholder } from "./placeholder.js"
// TODO: This will be replaced by the fee wallet

async function main(): Promise<void> {
  const networkId = process.env.NETWORK_ID || "1"

  if (!networkId) {
    console.error("NetworkId and backendUrl are required")
    console.error("Set NETWORK_ID and BACKEND_URL environment variables")
    process.exit(1)
  }

  // TODO: This will be replaced by the fee wallet, which we will initialize
  const { wallet, adminAccount, contractService } = await placeholder()

  const emailRegistry = new EmailRegistryServer(
    wallet as unknown as ObsidionWallet,
    adminAccount,
    networkId,
    contractService as unknown as ContractService,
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
