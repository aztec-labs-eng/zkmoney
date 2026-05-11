/**
 * CLI wrapper for the unified deployment script.
 *
 * Usage:
 *   pnpm run:deploy -n sandbox --version 0.6.0
 *   pnpm run:deploy -n testnet --version 0.6.0 --includes emailRegistry
 *   pnpm run:deploy -n sandbox --version 0.6.0 --tokens USDC
 *   pnpm run:deploy -n sandbox --version 0.6.0 --excludes USDC,DAI,WETH
 *
 * Options:
 *   -n, --network         Target network: sandbox, testnet, mainnet (default: sandbox)
 *   --version             Contract version (required)
 *   --includes            Comma-separated list of contracts to deploy (default: all)
 *   --excludes            Comma-separated list of contracts to skip
 *   --force               Force redeploy even if contract exists
 *   --deployTokens        Deploy all local test tokens (bridge + USDC)
 *   --tokens              Comma-separated tokens to deploy (e.g., USDC,DAI)
 *   --nodeUrl             Aztec node URL (default: http://localhost:8080)
 *   --l1RpcUrl            L1 RPC URL for fee bridging
 *   --l1ChainId           L1 chain ID (default: 31337 for sandbox)
 *   --adminSecretKey      Admin account secret key (hex)
 *   --operatorPrivateKey  Operator key for ObsidionFPC
 *   --portalAddress       L1 ObsidionTokenPortal address for bridge (default: EthAddress.ZERO)
 *   --registryPath        Path to deployed-contracts.json
 *   --sponsoredFpcAddress Override sponsored FPC address
 *   --recompilePaylinks   Recompile paylink contracts offline (no on-chain txs)
 *   --allowStalePaylinkClassIds  Skip the post-deploy auto-refresh when USDC/emailRegistry redeploy
 *   -h, --help            Show help
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY        Secret key for admin account (will generate new if not set)
 *   GOOGLE_CLIENT_ID        Google OAuth client ID for email registry
 *   BACKEND_URL             Backend URL for email registry
 *   L1_MNEMONIC             L1 wallet mnemonic for fee bridging
 *   ALCHEMY_SEPOLIA_RPC_URL Override testnet L1 RPC (falls back to public BlastAPI)
 *
 * Examples:
 *   # Full sandbox deployment
 *   pnpm run:deploy -n sandbox --version 0.6.0
 *
 *   # Deploy only email registry on testnet
 *   pnpm run:deploy -n testnet --version 0.6.0 --includes emailRegistry
 *
 *   # Deploy only USDC token
 *   pnpm run:deploy -n sandbox --version 0.6.0 --tokens USDC
 *
 *   # Force redeploy specific contracts
 *   pnpm run:deploy -n sandbox --version 0.6.0 --includes sponsorFPC --force
 */

import { parseArgs } from "node:util"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import { deployContracts } from "../src/deploy.js"
import type { DeployableContract } from "../src/deploy.types.js"
import { Network } from "@obsidion/sdk"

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
    operatorPrivateKey: { type: "string" },
    portalAddress: { type: "string" },
    depositorAddress: { type: "string" },
    recompilePaylinks: { type: "boolean", default: false },
    allowStalePaylinkClassIds: { type: "boolean", default: false },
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
  --version <version>         Contract version (required, e.g., "0.6.0")
  --includes <contracts>      Comma-separated contracts to deploy (default: all)
  --excludes <contracts>      Comma-separated contracts to skip
  --force                     Force redeploy even if contract exists
  --deployL1                  Deploy L1 bridge contracts (skipped by default)
  --deployTokens              Deploy all local test tokens (bridge + USDC)
  --tokens <tokens>           Deploy specific tokens (e.g., USDC,DAI)
  --nodeUrl <url>             Aztec node URL (default: http://localhost:8080)
  --l1RpcUrl <url>            L1 RPC URL for fee bridging
  --l1ChainId <id>            L1 chain ID (default: 31337 for sandbox)
  --adminSecretKey <key>      Admin account secret key (hex)
  --operatorPrivateKey <hex>  Operator Grumpkin private key for ObsidionFPC (32-byte hex)
  --portalAddress <hex>       L1 ObsidionTokenPortal address for bridge (default: EthAddress.ZERO)
  --registryPath <path>       Path to deployed-contracts.json
  --recompilePaylinks         Recompile paylink contracts offline (no wallet/PXE/on-chain txs)
  --allowStalePaylinkClassIds Skip the post-deploy auto-refresh of paylink class ids that
                              normally fires when USDC or emailRegistry is redeployed.
                              Operator override only — leaves @obsidion/core/constants stale.
  -h, --help                  Show this help message

Available Contracts:
  sponsorFPC, obsidionFPC, webauthnModule, devModule, emailRegistry, identityRegistry,
  obsidionAccount, USDC, DAI, WETH, paylinkEmail, paylinkDirect

Environment Variables:
  ADMIN_SECRET_KEY        Secret key for admin account
  GOOGLE_CLIENT_ID        Google OAuth client ID
  BACKEND_URL             Backend URL for email registry
  ALCHEMY_SEPOLIA_RPC_URL Override testnet L1 RPC (falls back to public BlastAPI)

Examples:
  # Full sandbox deployment
  pnpm run:deploy -n sandbox --version 0.6.0

  # Deploy only email registry on testnet
  pnpm run:deploy -n testnet --version 0.6.0 --includes emailRegistry

  # Deploy only USDC
  pnpm run:deploy -n sandbox --version 0.6.0 --tokens USDC

  # Deploy all except tokens
  pnpm run:deploy -n sandbox --version 0.6.0 --excludes USDC,DAI,WETH

  # Skip paylink compile + class registration (useful when zkPassport deps drift)
  pnpm run:deploy -n sandbox --version 0.9.0 --excludes emailRegistry,paylinkEmail,paylinkDirect
`)
  process.exit(0)
}

// Validate required arguments
if (!values.version) {
  console.error("Error: --version is required")
  console.error("Run with --help for usage information")
  process.exit(1)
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

// Run deployment
async function main() {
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
      sponsoredFpcAddress: values.sponsoredFpcAddress
        ? String(values.sponsoredFpcAddress)
        : undefined,
      operatorPrivateKey: values.operatorPrivateKey ? String(values.operatorPrivateKey) : undefined,
      portalAddress: values.portalAddress ? String(values.portalAddress) : undefined,
      depositorAddress: values.depositorAddress ? String(values.depositorAddress) : undefined,
      recompilePaylinks: Boolean(values.recompilePaylinks),
      allowStalePaylinkClassIds: Boolean(values.allowStalePaylinkClassIds),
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
