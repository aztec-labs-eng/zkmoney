// Add an audience (AUD) to the OidcKeyRegistry contract

import dotenv from "dotenv"
dotenv.config()

import { OidcKeyRegistryServer } from "../services/OidcKeyRegistryServer.js"
import { placeholder } from "./placeholder.js"

async function main(): Promise<void> {
  const aud = process.argv[2] || process.env.AUD

  if (!aud) {
    console.error("Usage: tsx update_aud.ts <AUD>  (or set the AUD environment variable)")
    process.exit(1)
  }

  const { wallet, adminAccount, contractService, networkId, sendOptions } = await placeholder()

  const registry = new OidcKeyRegistryServer(wallet, adminAccount, networkId, contractService)

  try {
    await registry.addAudToContract(aud, sendOptions)
  } catch (error) {
    console.error("Error adding aud to contract:", error)
    process.exit(1)
  }
  process.exit(0)
}

main().catch((error) => {
  console.error("Error:", error)
  process.exit(1)
})
