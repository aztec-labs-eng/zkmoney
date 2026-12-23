/**
 * CLI for the contract deployment at src/deploy.ts (built on @aztec-labs/aztec/deploy).
 *
 * Usage:
 *   pnpm run:deploy -n testnet --version 0.0.3
 *
 * The sandbox deploy runs through `pnpm deploy:contracts` in @obsidion/sandbox-env, which supplies
 * the sandbox's oxide pointer and domain owner key.
 *
 * Options:
 *   -n, --network         Target network: sandbox, testnet, mainnet (default: sandbox)
 *   --version             Version slot (default: CONTRACT_SERVICE_VERSION, the slot clients read)
 *   --nodeUrl             Aztec node URL (default per network)
 *   --l1RpcUrl            L1 RPC URL for fee bridging
 *   --l1ChainId           L1 chain ID (default per network)
 *   --adminSecretKey      Admin account secret key (hex; default: ADMIN_SECRET_KEY env)
 *   --dryRun              Print the resolved deploy params and exit — deploys, persists, and
 *                         fetches nothing
 *   --plan                Resolve every address and write the envelope — funds and sends nothing
 *   -h, --help            Show help
 *
 * There is no contract scoping and no force flag: the run always walks the whole step graph and
 * the on-chain inventory decides what actually deploys. Re-runs of a live slot are no-ops; changing
 * an artifact or a config moves that contract's deterministic address and redeploys just it.
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY        Secret key for the admin account
 *   L1_PRIVATE_KEY          L1 funder key (testnet/mainnet bridging)
 *   GOOGLE_CLIENT_ID        Google OAuth client ID(s), comma-separated (OidcKeyRegistry auds)
 *   FPC_PASSWORD            PasswordFPC constructor password (testnet/mainnet)
 *   CLAIM_FPC_PASSWORD      ClaimFPC configure password (testnet/mainnet)
 *   CLAIM_FPC_NAME_PORTAL_RECIPIENT     L2 address the NamePortal's attestations name (required)
 *   CLAIM_FPC_MIGRATION_CLAIM_DEADLINE  Latest NameClaim deadline of the migration rail (required)
 *   L1_RPC_URL_TESTNET      Testnet L1 RPC URL (falls back to public Sepolia)
 *   OXIDE_MANIFEST_URL      Oxide deployment manifest: a URL, or a local file path
 *   OXIDE_PORTAL            Portal of the manifest entry to pin
 *   MANIFEST_SLICE_PATH     Absolute path for the deployment manifest's contracts envelope
 *   DEPLOY_SOURCE_COMMIT    Commit the profile entry is keyed by
 *
 * MANIFEST_SLICE_PATH and DEPLOY_SOURCE_COMMIT are a pair, set by the deployment pipeline. Without
 * them the run is chain-only, which is what the direct `run:deploy:*` commands are.
 *
 * Paylink recompilation is `pnpm recompile:paylinks` in @obsidion/contracts.
 */

import { parseArgs } from "node:util"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deployContracts, planContracts } from "../src/deploy.js"
import { Network } from "@obsidion/sdk"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"

const { values } = parseArgs({
  options: {
    network: { type: "string", short: "n", default: Network.SANDBOX },
    version: { type: "string" },
    nodeUrl: { type: "string" },
    l1RpcUrl: { type: "string" },
    l1ChainId: { type: "string" },
    adminSecretKey: { type: "string" },
    dryRun: { type: "boolean", default: false },
    plan: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
  allowPositionals: false,
})

if (values.help) {
  console.log(`
Contract deployment (declarative, idempotent — see src/deploy.ts)

Usage:
  pnpm run:deploy [options]

Options:
  -n, --network <network>     Target network: sandbox, testnet, mainnet (default: sandbox)
  --version <version>         Version slot (default: CONTRACT_SERVICE_VERSION)
  --nodeUrl <url>             Aztec node URL (default per network)
  --l1RpcUrl <url>            L1 RPC URL for fee bridging
  --l1ChainId <id>            L1 chain ID (default per network)
  --adminSecretKey <key>      Admin account secret key (hex)
  --dryRun                    Print the resolved deploy params and exit — deploys,
                              persists, and fetches nothing. Use to verify workflow
                              inputs before a real apply.
  --plan                      Resolve every address and write the envelope — funds
                              and sends nothing.
  -h, --help                  Show this help message

The run always walks the whole step graph; the on-chain inventory decides what deploys.
Sandbox: pnpm deploy:contracts in @obsidion/sandbox-env
`)
  process.exit(0)
}

// Omitting --version means "the slot clients read": the config profile is generated from the
// envelope in this slot, so any other value is a deliberate pin.
if (!values.version) {
  values.version = CONTRACT_SERVICE_VERSION
}

const network = values.network as Network
if (![Network.SANDBOX, Network.TESTNET, Network.MAINNET].includes(network)) {
  console.error(`Error: Invalid network "${network}". Must be sandbox, testnet, or mainnet`)
  process.exit(1)
}

async function main() {
  if (values.dryRun) {
    console.log("=".repeat(60))
    console.log("DRY RUN — no contracts will be deployed.")
    console.log("=".repeat(60))
    console.log(
      JSON.stringify(
        {
          network,
          version: values.version,
          nodeUrl: values.nodeUrl,
          l1RpcUrl: values.l1RpcUrl,
          l1ChainId: values.l1ChainId,
          // Secrets intentionally redacted.
          adminSecretKey: values.adminSecretKey ? "<set>" : undefined,
        },
        null,
        2,
      ),
    )
    process.exit(0)
  }

  try {
    const options = {
      network,
      version: String(values.version),
      nodeUrl: values.nodeUrl,
      l1RpcUrl: values.l1RpcUrl,
      l1ChainId: values.l1ChainId ? parseInt(values.l1ChainId, 10) : undefined,
      adminSecretKey: values.adminSecretKey ? Fr.fromString(values.adminSecretKey) : undefined,
      manifestSlicePath: process.env.MANIFEST_SLICE_PATH || undefined,
      sourceCommit: process.env.DEPLOY_SOURCE_COMMIT || undefined,
    }
    if (values.plan) console.log(JSON.stringify(await planContracts(options), null, 2))
    else await deployContracts(options)
  } catch (error) {
    console.error("\n❌ Deployment failed:", error)
    process.exit(1)
  }
}

main()
