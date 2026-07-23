import { createAztecDeploymentWallet, ensureSponsoredFpcPublished } from "./deploySandboxOxide.js"

/**
 * Publishes the canonical SponsoredFPC to a running sandbox node, without redeploying the rest of
 * the oxide stack. The resolver-service's broadcaster resolves the FPC via `node.getContract`, so
 * it must be node-visible; a fresh `deploySandboxOxide.ts` run does this too, but re-running that
 * would redeploy every contract. Use this to fix an already-running sandbox in place. Idempotent.
 */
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
