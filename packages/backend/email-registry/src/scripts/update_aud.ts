// Add an audience (AUD) to the Email Registry contract

import dotenv from "dotenv"
dotenv.config()

import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import type { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import { placeholder } from "./placeholder.js"

async function main(): Promise<void> {
  const aud = process.argv[2] || process.env.AUD
  const networkId = process.env.NETWORK_ID || "1"

  if (!aud || !networkId) {
    console.error("Aud and networkId are required")
    process.exit(1)
  }

  const { wallet, adminAccount, contractService } = await placeholder()

  const emailRegistry = new EmailRegistryServer(
    wallet as unknown as ObsidionWallet,
    adminAccount,
    networkId,
    contractService as unknown as ContractService,
  )

  try {
    await emailRegistry.addAudToContract(aud)
  } catch (error) {
    console.error("Error adding aud to contract:", error)
    process.exit(1)
  }
  console.log("Aud added to contract")
  process.exit(0)
}

main().catch((error) => {
  console.error("Error:", error)
  process.exit(1)
})
