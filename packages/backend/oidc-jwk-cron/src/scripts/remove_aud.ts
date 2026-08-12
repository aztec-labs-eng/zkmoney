// Remove an audience (AUD) from the OidcKeyRegistry contract

import dotenv from "dotenv"
dotenv.config()

import { OidcKeyRegistryServer } from "../services/OidcKeyRegistryServer.js"
import { placeholder } from "./placeholder.js"

async function main(): Promise<void> {
  const aud = process.argv[2] || process.env.AUD

  if (!aud) {
    console.error("Usage: tsx remove_aud.ts <AUD>  (or set the AUD environment variable)")
    process.exit(1)
  }

  const { wallet, adminAccount, contractService, networkId, sendOptions } = await placeholder()

  const registry = new OidcKeyRegistryServer(wallet, adminAccount, networkId, contractService)

  try {
    console.log(`Removing AUD ${aud} from contract...`)
    await registry.removeAudFromContract(aud, sendOptions)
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
