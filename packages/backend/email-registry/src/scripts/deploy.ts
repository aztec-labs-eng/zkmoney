// Deploy and initialize the Email Registry contract with initial AUD and JWKs

import dotenv from "dotenv"
dotenv.config()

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
    console.error("Usage: tsx deploy.ts <AUD>")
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
    console.log("Deploying Email Registry contract...")
    const contract = await emailRegistry.deployEmailRegistryAndInitialize(aud)
    console.log("✓ Email Registry deployed successfully")
    console.log("Contract Address:", contract.address.toString())
  } catch (error) {
    console.error("Error deploying Email Registry:", error)
    process.exit(1)
  }
  process.exit(0)
}

main().catch((error) => {
  console.error("Error:", error)
  process.exit(1)
})
