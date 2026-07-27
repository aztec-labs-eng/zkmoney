import { readFileSync } from "fs"
import { resolve } from "path"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"
import { ensureSponsorFpcFunded } from "../src/ensureSponsorFpcFunded.js"
import { createAztecDeploymentWallet } from "./deploySandboxOxide.js"

const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
const DEFAULT_L1_RPC_URL = "http://localhost:8545"
const DEFAULT_REGISTRY_PATH = "address-registry/deployed-contracts.json"
const DEFAULT_VERSION = CONTRACT_SERVICE_VERSION

function env(name: string, fallback: string): string {
  return process.env[name] || fallback
}

function readSponsorFpcAddress(version: string): string {
  const registry = JSON.parse(readFileSync(resolve(DEFAULT_REGISTRY_PATH), "utf8"))
  const address = registry[version]?.sponsorFPC?.address?.sandbox
  if (!address) {
    throw new Error(`sponsorFPC has no sandbox address recorded for version ${version} — deploy it first`)
  }
  return address
}

// Standalone entry for the sandbox sponsorFPC check-and-fund (the deploy script
// runs the same check automatically; see src/ensureSponsorFpcFunded.ts).
async function main(): Promise<void> {
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const version = env("OXIDE_SANDBOX_VERSION_OBSIDION", DEFAULT_VERSION)
  const sponsorFpcAddress = AztecAddress.fromStringUnsafe(readSponsorFpcAddress(version))

  const { wallet, from, paymentMethod } = await createAztecDeploymentWallet(
    env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL),
  )

  try {
    await ensureSponsorFpcFunded({ wallet, from, paymentMethod, sponsorFpcAddress, l1RpcUrl })
  } finally {
    await wallet.stop()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
