/**
 * CLI wrapper for the unified deployment script.
 *
 * Usage:
 *   pnpm run:deploy -n sandbox --version 0.0.2
 *   pnpm run:deploy -n testnet --version 0.0.2 --includes oidcKeyRegistry
 *
 * Options:
 *   -n, --network         Target network: sandbox, testnet, mainnet (default: sandbox)
 *   --version             Contract version (default: CONTRACT_SERVICE_VERSION, the slot clients read)
 *   --includes            Comma-separated list of contracts to deploy (default: all)
 *   --excludes            Comma-separated list of contracts to skip
 *   --force               Force redeploy even if contract exists
 *   --nodeUrl             Aztec node URL (default: http://localhost:8080)
 *   --l1RpcUrl            L1 RPC URL for fee bridging
 *   --l1ChainId           L1 chain ID (default: 31337 for sandbox)
 *   --adminSecretKey      Admin account secret key (hex)
 *   --portalAddress       L1 OxidePortal address for bridge (default: EthAddress.ZERO)
 *   --registryPath        Path to deployed-contracts.json
 *   --sponsoredFpcAddress Override sponsored FPC address
 *   --recompilePaylinks   Recompile paylink contracts offline (no on-chain txs)
 *   -h, --help            Show help
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY        Secret key for admin account (will generate new if not set)
 *   GOOGLE_CLIENT_ID        Google OAuth client ID for email registry
 *   EMAIL_REGISTRY_URL      Email-registry URL (self-reference embedded in deployed contracts)
 *   L1_MNEMONIC             L1 wallet mnemonic for fee bridging
 *   L1_RPC_URL_TESTNET      Testnet L1 RPC URL (falls back to public Sepolia)
 *
 * Examples:
 *   # Full sandbox deployment
 *   pnpm run:deploy -n sandbox --version 0.0.2
 *
 *   # Deploy only email registry on testnet
 *   pnpm run:deploy -n testnet --version 0.0.2 --includes oidcKeyRegistry
 *
 *   # Force redeploy specific contracts
 *   pnpm run:deploy -n sandbox --version 0.0.2 --includes sponsorFPC --force
 */

import { parseArgs } from "node:util"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import { deployContracts } from "../src/deploy.js"
import type { DeployableContract } from "../src/deploy.types.js"
import { Network } from "@obsidion/sdk"
import { CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"

// Parse command line arguments
const { values } = parseArgs({
  options: {
    network: { type: "string", short: "n", default: Network.SANDBOX },
    version: { type: "string" },
    includes: { type: "string", multiple: true },
    excludes: { type: "string", multiple: true },
    force: { type: "boolean", default: false },
    deployL1: { type: "boolean", default: false },
    deployTokens: { type: "boolean", default: false },
    tokens: { type: "string", multiple: true },
    nodeUrl: { type: "string" },
    l1RpcUrl: { type: "string" },
    l1ChainId: { type: "string" },
    adminSecretKey: { type: "string" },
    adminSalt: { type: "string" },
    registryPath: { type: "string" },
    sponsoredFpcAddress: { type: "string" },
    portalAddress: { type: "string" },
    depositorAddress: { type: "string" },
    recompilePaylinks: { type: "boolean", default: false },
    feeJuiceAmount: { type: "string" },
    dryRun: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: false,
  allowPositionals: false,
})

// Show help
if (values.help) {
  console.log(`
Unified Deployment Script

Usage:
  pnpm run:deploy [options]

Options:
  -n, --network <network>     Target network: sandbox, testnet, mainnet (default: sandbox)
  --version <version>         Contract version (required, e.g., "0.0.2")
  --includes <contracts>      Comma-separated contracts to deploy (default: all)
  --excludes <contracts>      Comma-separated contracts to skip
  --force                     Force redeploy even if contract exists
  --feeJuiceAmount <n>        Fee juice to bridge into each FPC reserve, in whole fee juice
                              (e.g. 1000). Testnet/mainnet only. Default 1000
  --nodeUrl <url>             Aztec node URL (default: http://localhost:8080)
  --l1RpcUrl <url>            L1 RPC URL for fee bridging
  --l1ChainId <id>            L1 chain ID (default: 31337 for sandbox)
  --adminSecretKey <key>      Admin account secret key (hex)
  --portalAddress <hex>       L1 OxidePortal address for bridge (default: EthAddress.ZERO)
  --registryPath <path>       Path to deployed-contracts.json
  --recompilePaylinks         Recompile paylink contracts offline (no wallet/PXE/on-chain txs)
  --dryRun                    Print the resolved deploy params and exit before any
                              network calls or contract deployments. Use to verify
                              workflow inputs before a real apply.
  -h, --help                  Show this help message

Available Contracts:
  sponsorFPC (not on mainnet), obsidionFPC, passwordFPC, claimFpc,
  webauthnModule, devModule, oidcKeyRegistry, obsidionAccount,
  assertedToken, paylinkEmail, paylinkDirect

Environment Variables:
  ADMIN_SECRET_KEY        Secret key for admin account
  FPC_PASSWORD            PasswordFPC fee password (required on testnet and mainnet)
  PASSWORD_FPC_SALT       Salt for the PasswordFPC address (default 1); change to redeploy
                          against an unchanged artifact
  *_FEE_JUICE_AMOUNT      Per-FPC funding override in wei (PASSWORD_FPC_, OBSIDION_FPC_,
                          CLAIM_FPC_, SPONSOR_FPC_). Wins over --feeJuiceAmount
  *_MIN_BALANCE           Per-FPC top-up threshold in wei, same prefixes
  GOOGLE_CLIENT_ID        Google OAuth client ID
  EMAIL_REGISTRY_URL      Email-registry URL (self-reference embedded in deployed contracts)
  L1_RPC_URL_TESTNET      Testnet L1 RPC URL (falls back to public Sepolia)

Examples:
  # Full sandbox deployment
  pnpm run:deploy -n sandbox --version 0.0.2

  # Deploy only OIDC key registry on testnet
  pnpm run:deploy -n testnet --version 0.0.2 --includes oidcKeyRegistry

  # Skip paylink compile + class registration (useful when the paylink contracts are unchanged)
  pnpm run:deploy -n sandbox --version 0.0.2 --excludes oidcKeyRegistry,paylinkEmail,paylinkDirect
`)
  process.exit(0)
}

if (values.deployL1 || values.deployTokens || values.tokens?.length) {
  console.error(
    "Error: local L1/token deployment flags are retired. Run `pnpm oxide:sandbox:deploy` to " +
      "configure Oxide-owned sandbox contracts, then run `pnpm run:deploy` only for Obsidion-owned contracts.",
  )
  process.exit(1)
}

// Omitting --version means "the slot clients read": address-registry serves CONTRACT_SERVICE_VERSION
// as latest and every ContractService stamps it locally, so any other value is a deliberate pin.
if (!values.version) {
  values.version = CONTRACT_SERVICE_VERSION
}

// Validate network
// ?? LOL
const network = values.network as Network
if (![Network.SANDBOX, Network.TESTNET, Network.MAINNET].includes(network)) {
  console.error(`Error: Invalid network "${network}". Must be sandbox, testnet, or mainnet`)
  process.exit(1)
}

// Parse comma-separated values
const includes = values.includes?.flatMap((v) => String(v).split(",")) as
  | DeployableContract[]
  | undefined
const excludes = values.excludes?.flatMap((v) => String(v).split(",")) as
  | DeployableContract[]
  | undefined
const deployTokens = values.tokens?.flatMap((v) => String(v).split(","))

/**
 * `--feeJuiceAmount` is whole fee juice, not wei: a CI text box holding 21 digits is one fat
 * finger away from bridging ten times the intended amount on mainnet.
 */
const FEE_JUICE_DECIMALS = 10n ** 18n
const feeJuiceAmount = ((): bigint | undefined => {
  if (values.feeJuiceAmount === undefined) {
    return undefined
  }
  const raw = String(values.feeJuiceAmount).trim()
  if (!/^[0-9]+$/.test(raw) || BigInt(raw) === 0n) {
    console.error(`--feeJuiceAmount must be a positive whole number of fee juice, got "${raw}"`)
    process.exit(1)
  }
  if (network === Network.SANDBOX) {
    console.error(
      "--feeJuiceAmount is not supported on sandbox: bridging there mints, and the portal fixes " +
        "the amount. Drop the flag, or target testnet/mainnet.",
    )
    process.exit(1)
  }
  return BigInt(raw) * FEE_JUICE_DECIMALS
})()

// Run deployment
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
          includes,
          excludes,
          forceRedeploy: Boolean(values.force),
          deployL1: Boolean(values.deployL1),
          deployLocalTokens: Boolean(values.deployTokens),
          deployTokens,
          nodeUrl: values.nodeUrl,
          l1RpcUrl: values.l1RpcUrl,
          l1ChainId: values.l1ChainId,
          registryPath: values.registryPath,
          recompilePaylinks: Boolean(values.recompilePaylinks),
          feeJuiceAmount: feeJuiceAmount?.toString(),
          // Secrets intentionally redacted.
          adminSecretKey: values.adminSecretKey ? "<set>" : undefined,
          adminSalt: values.adminSalt ? "<set>" : undefined,
        },
        null,
        2,
      ),
    )
    process.exit(0)
  }

  try {
    const summary = await deployContracts({
      network,
      version: String(values.version),
      nodeUrl: values.nodeUrl ? String(values.nodeUrl) : undefined,
      includes,
      excludes,
      forceRedeploy: Boolean(values.force),
      deployL1: Boolean(values.deployL1),
      deployLocalTokens: Boolean(values.deployTokens),
      deployTokens,
      l1RpcUrl: values.l1RpcUrl ? String(values.l1RpcUrl) : undefined,
      l1ChainId: values.l1ChainId ? parseInt(String(values.l1ChainId), 10) : undefined,
      adminSecretKey: values.adminSecretKey
        ? Fr.fromString(String(values.adminSecretKey))
        : undefined,
      adminSalt: values.adminSalt ? Fr.fromString(String(values.adminSalt)) : undefined,
      registryPath: values.registryPath ? String(values.registryPath) : undefined,
      feeJuiceAmount,
      sponsoredFpcAddress: values.sponsoredFpcAddress
        ? String(values.sponsoredFpcAddress)
        : undefined,
      portalAddress: values.portalAddress ? String(values.portalAddress) : undefined,
      depositorAddress: values.depositorAddress ? String(values.depositorAddress) : undefined,
      recompilePaylinks: Boolean(values.recompilePaylinks),
    })

    // Exit with error code if there were errors
    if (summary.errors.length > 0) {
      process.exit(1)
    }
  } catch (error) {
    console.error("\n❌ Deployment failed:", error)
    process.exit(1)
  }
}

main()
