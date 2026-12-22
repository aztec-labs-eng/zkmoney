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
