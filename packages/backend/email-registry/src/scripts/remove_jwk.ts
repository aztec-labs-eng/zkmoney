// Remove a specific JWK ID from the Email Registry contract

import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import { TESTNET_TIMEOUT } from "../../../../aztec-contracts/src/utils/constants.js"
import { placeholder } from "./placeholder.js"
import type { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
// TODO: This will be replaced by the fee wallet

async function main(): Promise<void> {
  const jwkId = process.argv[2] || process.env.JWK_ID
  const networkId = process.env.NETWORK_ID || "1"
  const backendUrl = process.env.BACKEND_URL || "http://localhost:3000"

  if (!jwkId || !networkId || !backendUrl) {
    console.error("JWK ID, networkId and backendUrl are required")
    console.error("Usage: tsx remove_jwk.ts <JWK_ID>")
    console.error("Or set JWK_ID, NETWORK_ID, and BACKEND_URL environment variables")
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

  try {
    console.log(`Checking if JWK ID ${jwkId} is valid in contract...`)

    const jwkIdFr = BigInt(jwkId)
    const isValid = await emailRegistry.simulatePublicIsValidJwk(jwkIdFr)

    if (!isValid) {
      console.log("✗ JWK ID is not currently valid in the contract")
      process.exit(1)
    }

    console.log("Removing JWK ID from contract...")
    const contract = await emailRegistry.getEmailRegistry()

    const tx = contract
      .withWallet(wallet as unknown as ObsidionWallet)
      .methods.remove_jwk(jwkIdFr)
      .send({ from: adminAccount.getAddress() })

    await tx.wait({
      timeout: TESTNET_TIMEOUT,
    })

    console.log("✓ JWK ID removed successfully from contract")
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
