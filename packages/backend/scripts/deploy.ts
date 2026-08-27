/**
 * CLI for the contract deployment at src/deploy.ts (built on @aztec/aztec/deploy).
 *
 * Usage:
 *   pnpm run:deploy -n sandbox
 *   pnpm run:deploy -n testnet --version 0.0.3
 *
 * Options:
 *   -n, --network         Target network: sandbox, testnet, mainnet (default: sandbox)
 *   --version             Version slot (default: CONTRACT_SERVICE_VERSION, the slot clients read)
 *   --nodeUrl             Aztec node URL (default per network)
 *   --l1RpcUrl            L1 RPC URL for fee bridging
 *   --l1ChainId           L1 chain ID (default per network)
 *   --adminSecretKey      Admin account secret key (hex; default: ADMIN_SECRET_KEY env)
 *   --dryRun              Print the resolved deploy params and exit — deploys and persists
 *                         nothing (a dry run resolves the candidate but never reads ClaimFPC)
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
 *   FACTORY_RESOLUTION_PATH The gate resolver's persisted factory resolution
 *                           (scripts/resolveAccountFactory.ts writes it; the deploy consumes it).
 *                           A launcher that runs both halves sets this so they share one file;
 *                           left unset, this CLI makes a private temp one and removes it on exit,
 *                           so a resolution can never outlive the invocation that produced it.
 *
 * MANIFEST_SLICE_PATH and DEPLOY_SOURCE_COMMIT are a pair, set by the deployment pipeline. Without
 * them the run is chain-only, which is what the direct `run:deploy:*` commands are.
 *
 * Paylink recompilation moved to its own command: `pnpm recompile:paylinks`.
 */

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { Fr } from "@aztec/aztec.js/fields"
import { deployContracts } from "../src/deploy.js"
import { runResolve } from "./resolveAccountFactory.js"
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
    newFactory: { type: "boolean", default: false },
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
  --version <version>         Version slot (default: CONTRACT_SERVICE_VERSION)
  --nodeUrl <url>             Aztec node URL (default per network)
  --l1RpcUrl <url>            L1 RPC URL for fee bridging
  --l1ChainId <id>            L1 chain ID (default per network)
  --adminSecretKey <key>      Admin account secret key (hex)
  --newFactory                Create a fresh OxideAccountFactory instead of reusing the
                              recorded one. Irreversible, and every bootstrap key then
                              derives a different OxideAccount — so it only takes effect
                              against a ClaimFPC that is not yet configured, which needs a
                              fresh salt from oxide and an FPCFunderDAI redeploy.
  --dryRun                    Print the resolved deploy params and exit — deploys and
                              persists nothing. It reports what the RESOLVER found and does
                              not consult ClaimFPC (no wallet exists yet), so a real run may
                              adopt a different factory.
  -h, --help                  Show this help message

The run always walks the whole step graph; the on-chain inventory decides what deploys.
Paylink recompilation: pnpm recompile:paylinks
`)
  process.exit(0)
}

// Omitting --version means "the slot clients read": every ContractService stamps CONTRACT_SERVICE_VERSION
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
  let factoryCandidate: string | undefined
  let ownedResolutionDir: string | undefined
  if (network !== Network.SANDBOX) {
    // The direct CLI path never passes through contracts-deploy.sh, so the same gate resolver
    // runs in-process — no deploy surface bypasses the protocol, dry runs included (a dry run
    // resolves and validates but persists nothing).
    if (!process.env.FACTORY_RESOLUTION_PATH) {
      ownedResolutionDir = mkdtempSync(join(tmpdir(), "obsidion-factory-"))
      process.env.FACTORY_RESOLUTION_PATH = join(ownedResolutionDir, "factory-resolution.json")
    }
    const resolution = await runResolve(values.dryRun ?? false, {
      network,
      l1RpcUrl: values.l1RpcUrl,
      newFactory: values.newFactory ?? false,
    })
    factoryCandidate = resolution.kind === "none" ? undefined : resolution.address
  }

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
          // The resolver's candidate, shown here where it can still be checked. A dry run has no
          // wallet, so it never reads the deployed ClaimFPC — the real run may adopt a different
          // factory from there, and this field does not claim otherwise.
          accountFactory: factoryCandidate ?? "<none resolved — the real run reads ClaimFPC>",
          accountFactorySource: "resolver candidate; ClaimFPC not consulted (no wallet in a dry run)",
          // Secrets intentionally redacted.
          adminSecretKey: values.adminSecretKey ? "<set>" : undefined,
        },
        null,
        2,
      ),
    )
    discardOwnedResolutionDir(ownedResolutionDir)
    process.exit(0)
  }

  try {
    await deployContracts({
      network,
      version: String(values.version),
      nodeUrl: values.nodeUrl,
      l1RpcUrl: values.l1RpcUrl,
      l1ChainId: values.l1ChainId ? parseInt(values.l1ChainId, 10) : undefined,
      adminSecretKey: values.adminSecretKey ? Fr.fromString(values.adminSecretKey) : undefined,
      manifestSlicePath: process.env.MANIFEST_SLICE_PATH || undefined,
      sourceCommit: process.env.DEPLOY_SOURCE_COMMIT || undefined,
    })
  } catch (error) {
    console.error("\n❌ Deployment failed:", error)
    process.exit(1)
  } finally {
    discardOwnedResolutionDir(ownedResolutionDir)
  }
}

/** Only ever removes a directory this process made — a leftover one is a stale resolution waiting to be found. */
function discardOwnedResolutionDir(dir: string | undefined): void {
  if (dir) rmSync(dir, { recursive: true, force: true })
}

main()
