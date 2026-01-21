// Update JWK IDs from Google public keys - adds new keys and removes outdated ones

import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { ObsidionWalletTest } from "@obsidion/sdk"
import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import { EmailRegistryServer } from "../../../../aztec-contracts/src/email/EmailRegistryServer.js"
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
  const { wallet, adminAccount } = await placeholder()

  const emailRegistry = new EmailRegistryServer(
    wallet as unknown as ObsidionWallet,
    adminAccount,
    backendUrl,
    networkId,
  )

  try {
    console.log("Updating JWK IDs from Google public keys...")
    await emailRegistry.updateContractJWK_ID(false)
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
