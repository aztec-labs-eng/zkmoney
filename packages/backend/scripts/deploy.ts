/**
 * CLI for the contract deployment at src/deploy.ts (built on @aztec/aztec/deploy).
 *
 * Usage:
 *   pnpm run:deploy -n sandbox
 *   pnpm run:deploy -n testnet --version 0.0.3
 *
 * Options:
 *   -n, --network         Target network: sandbox, testnet, mainnet (default: sandbox)
 *   --version             Registry slot (default: CONTRACT_SERVICE_VERSION, the slot clients read)
 *   --nodeUrl             Aztec node URL (default per network)
 *   --l1RpcUrl            L1 RPC URL for fee bridging
 *   --l1ChainId           L1 chain ID (default per network)
 *   --adminSecretKey      Admin account secret key (hex; default: ADMIN_SECRET_KEY env)
 *   --registryPath        Path to deployed-contracts.json
 *   --dryRun              Print the resolved deploy params and exit before any network calls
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
 *   L1_RPC_URL_TESTNET      Testnet L1 RPC URL (falls back to public Sepolia)
 *   MANIFEST_SLICE_PATH     Absolute path for the deployment manifest's contracts envelope
 *   DEPLOY_SOURCE_COMMIT    Commit the profile entry is keyed by
 *
 * MANIFEST_SLICE_PATH and DEPLOY_SOURCE_COMMIT are a pair, set by the deployment pipeline. Without
 * them the run is ledger-only, which is what the direct `run:deploy:*` commands do.
 *
 * Mainnet-only:
 *   OXIDE_EXPECTED_GIT_SHA        Required. Same-sha parity on the oxide manifest read that binds
 *                                 ClaimFPC's constants (the gate sync-from-oxide already enforces).
 *   EXPECT_MAINNET_FACTORY        Required on configuring runs. The factory account-service uses
 *                                 (SSM OXIDE_ACCOUNT_FACTORY); must equal the registry-recorded one.
 *   ALLOW_MAINNET_FACTORY_DEPLOY  Set to 1 only to deliberately CREATE-deploy a first factory when
 *                                 l1Addresses.mainnet.factory is unrecorded. Such a run is
 *                                 provision-only: it records the address, prints the propagation
 *                                 checklist, and stops before any L2 work.
 *
 * Paylink recompilation moved to its own command: `pnpm recompile:paylinks`.
 */

import { parseArgs } from "node:util"
import { Fr } from "@aztec/aztec.js/fields"
import { deployContracts } from "../src/deploy.js"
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
    registryPath: { type: "string" },
    dryRun: { type: "boolean", default: false },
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
  --version <version>         Registry slot (default: CONTRACT_SERVICE_VERSION)
  --nodeUrl <url>             Aztec node URL (default per network)
  --l1RpcUrl <url>            L1 RPC URL for fee bridging
  --l1ChainId <id>            L1 chain ID (default per network)
  --adminSecretKey <key>      Admin account secret key (hex)
  --registryPath <path>       Path to deployed-contracts.json
  --dryRun                    Print the resolved deploy params and exit before any
                              network calls or contract deployments. Use to verify
                              workflow inputs before a real apply.
  -h, --help                  Show this help message

The run always walks the whole step graph; the on-chain inventory decides what deploys.
Paylink recompilation: pnpm recompile:paylinks
`)
  process.exit(0)
}

// Omitting --version means "the slot clients read": address-registry serves CONTRACT_SERVICE_VERSION
// as latest and every ContractService stamps it locally, so any other value is a deliberate pin.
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
          registryPath: values.registryPath,
          allowMainnetFactoryDeploy: process.env.ALLOW_MAINNET_FACTORY_DEPLOY === "1",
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
    const result = await deployContracts({
      network,
      version: String(values.version),
      nodeUrl: values.nodeUrl,
      l1RpcUrl: values.l1RpcUrl,
      l1ChainId: values.l1ChainId ? parseInt(values.l1ChainId, 10) : undefined,
      adminSecretKey: values.adminSecretKey ? Fr.fromString(values.adminSecretKey) : undefined,
      registryPath: values.registryPath,
      manifestSlicePath: process.env.MANIFEST_SLICE_PATH || undefined,
      sourceCommit: process.env.DEPLOY_SOURCE_COMMIT || undefined,
    })
    if (result.provisionedFactory) {
      console.log(`
🏭 Provision-only run: OxideAccountFactory deployed at ${result.provisionedFactory}.
   No L2 work ran — the address must propagate before a configuring re-run binds it:
   1. Seed account-service SSM:
      iac/scripts/seed-secrets.sh prod --rotate account-service/OXIDE_ACCOUNT_FACTORY
   2. Commit packages/backend/address-registry/deployed-contracts.json (stage that path explicitly)
   3. Publish the served address registry (S3 addresses/<slot>.json + the latest.json flip)
   4. Update every extant S3 slot object — each carries the whole top-level l1Addresses block
   Then re-run this deploy; it will reuse the recorded factory.`)
      process.exit(0)
    }
  } catch (error) {
    console.error("\n❌ Deployment failed:", error)
    process.exit(1)
  }
}

main()
