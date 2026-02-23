// Remove an audience (AUD) from the Email Registry contract
import { ObsidionWallet } from "../../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
import type { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { EmailRegistryServer } from "../services/EmailRegistryServer.js"
import { placeholder } from "./placeholder.js"

// TODO: This will be replaced by the fee wallet

async function main(): Promise<void> {
  const aud = process.argv[2] || process.env.AUD
  const networkId = process.env.NETWORK_ID || "1"
  const backendUrl = process.env.BACKEND_URL || "http://localhost:3000"

  if (!aud || !networkId || !backendUrl) {
    console.error("Aud, networkId and backendUrl are required")
    console.error("Usage: tsx remove_aud.ts <AUD>")
    console.error("Or set AUD, NETWORK_ID, and BACKEND_URL environment variables")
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
    console.log(`Removing AUD ${aud} from contract...`)
    await emailRegistry.removeAudFromContract(aud)
    console.log("✓ AUD removed from contract")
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
