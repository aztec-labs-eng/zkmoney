// Remove an audience (AUD) from the Email Registry contract

import dotenv from "dotenv"
dotenv.config()

import type { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import type { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import { placeholder } from "./placeholder.js"

async function main(): Promise<void> {
  const aud = process.argv[2] || process.env.AUD
  const networkId = process.env.NETWORK_ID || "1"

  if (!aud || !networkId) {
    console.error("Aud and networkId are required")
    console.error("Usage: tsx remove_aud.ts <AUD>")
    console.error("Or set AUD and NETWORK_ID environment variables")
    process.exit(1)
  }

  const { wallet, adminAccount } = await placeholder()

  const emailRegistry = new EmailRegistryServer(
    wallet as unknown as ObsidionWallet,
    adminAccount,
    networkId,
  )

  try {
    console.log(`Removing AUD ${aud} from contract...`)
    await emailRegistry.removeAudFromContract(aud)
    console.log("AUD removed from contract")
  } catch (error) {
    console.error("Error removing AUD from contract:", error)
    process.exit(1)
  }
  process.exit(0)
}

main().catch((error) => {
  console.error("Error:", error)
  process.exit(1)
})
