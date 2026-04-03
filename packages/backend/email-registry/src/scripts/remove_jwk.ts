// Remove a specific JWK ID from the Email Registry contract

import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import { placeholder } from "./placeholder.js"

async function main(): Promise<void> {
  const jwkId = process.argv[2] || process.env.JWK_ID
  const networkId = process.env.NETWORK_ID || "1"

  if (!jwkId || !networkId) {
    console.error("JWK ID and networkId are required")
    console.error("Usage: tsx remove_jwk.ts <JWK_ID>")
    console.error("Or set JWK_ID and NETWORK_ID environment variables")
    process.exit(1)
  }

  const { wallet, adminAccount } = await placeholder()

  const emailRegistry = new EmailRegistryServer(
    wallet as unknown as ObsidionWallet,
    adminAccount,
    networkId,
  )

  try {
    console.log(`Checking if JWK ID ${jwkId} is valid in contract...`)

    const jwkIdFr = BigInt(jwkId)
    const isValid = await emailRegistry.simulatePublicIsValidJwk(jwkIdFr)

    if (!isValid) {
      console.log("JWK ID is not currently valid in the contract")
      process.exit(1)
    }

    console.log("Removing JWK ID from contract...")
    await emailRegistry.removeJWK(jwkIdFr)

    console.log("JWK ID removed successfully from contract")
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
