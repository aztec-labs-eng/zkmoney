import { createAztecDeploymentWallet, ensureSponsoredFpcPublished } from "./deploySandboxOxide.js"

function env(name: string, fallback: string): string {
  return process.env[name] || fallback
}

async function main(): Promise<void> {
  const aztecNodeUrl = env("AZTEC_NODE_URL", "http://localhost:8080")
  const { node, wallet, from, paymentMethod } = await createAztecDeploymentWallet(aztecNodeUrl)
  try {
    await ensureSponsoredFpcPublished({ node, wallet, from, paymentMethod })
  } finally {
    await wallet.stop()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
