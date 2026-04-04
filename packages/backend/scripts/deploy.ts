#!/usr/bin/env tsx
/**
 * CLI Entry Point for Unified Deployment Script
 *
 * Usage:
 *   pnpm run:deploy -n sandbox --version 0.6.0
 *   pnpm run:deploy -n testnet --version 0.6.0 --includes emailRegistry,identityRegistry
 *   pnpm run:deploy -n sandbox --excludes USDC,DAI,WETH
 *   pnpm run:deploy -n testnet --artifactMode uploadOnly
 *
 * Options:
 *   -n, --network         Target network: sandbox, testnet, mainnet (default: sandbox)
 *   --version             Contract version (required)
 *   --includes            Comma-separated list of contracts to deploy (default: all)
 *   --excludes            Comma-separated list of contracts to skip
 *   --force               Force redeploy even if contract exists
 *   --artifactMode        Artifact handling: skip, upload, uploadOnly (default: skip)
 *   --deployTokens        Deploy local test tokens
 *   --nodeUrl             Aztec node URL (default: http://localhost:8080)
 *   --l1RpcUrl            L1 RPC URL for fee bridging
 *   --portalAddress       L1 ObsidionTokenPortal address for bridge (default: EthAddress.ZERO)
 *   --help                Show this help message
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY      Secret key for admin account (will generate new if not set)
 *   GOOGLE_CLIENT_ID      Google OAuth client ID for email registry
 *   BACKEND_URL           Backend URL for email registry
 *   L1_MNEMONIC           L1 wallet mnemonic for fee bridging
 *
 * Examples:
 *   # Full sandbox deployment
 *   pnpm deploy --network sandbox --version 0.6.0
 *
 *   # Partial testnet deployment
 *   pnpm deploy --network testnet --version 0.6.0 --includes emailRegistry
 *
 *   # Upload artifacts only (no deployment)
 *   pnpm deploy --network testnet --version 0.6.0 --artifactMode uploadOnly
 *
 *   # Force redeploy specific contracts
 *   pnpm deploy --network sandbox --version 0.6.0 --includes sponsorFPC --force
 */

import { parseArgs } from "node:util"
import { Fr, Fq } from "@aztec/aztec.js/fields"
import { deployContracts } from "../src/deploy.js"
import type { DeployableContract, ArtifactMode } from "../src/deploy.types.js"

// Parse command line arguments
const { values } = parseArgs({
  options: {
    network: { type: "string", short: "n", default: "sandbox" },
    version: { type: "string" },  // No short flag to avoid pnpm -v conflict
    includes: { type: "string", multiple: true },
    excludes: { type: "string", multiple: true },
    force: { type: "boolean", default: false },
    artifactMode: { type: "string", default: "skip" },
    deployTokens: { type: "boolean", default: false },
    nodeUrl: { type: "string" },
    l1RpcUrl: { type: "string" },
    l1ChainId: { type: "string" },
    adminSecretKey: { type: "string" },
    adminSalt: { type: "string" },
    registryPath: { type: "string" },
    sponsoredFpcAddress: { type: "string" },
    operatorPrivateKey: { type: "string" },
    certChainVkeyHash: { type: "string" },
    portalAddress: { type: "string" },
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
  --artifactMode <mode>       skip | upload | uploadOnly (default: skip)
  --deployTokens              Deploy local test tokens
  --nodeUrl <url>             Aztec node URL (default: http://localhost:8080)
  --l1RpcUrl <url>            L1 RPC URL for fee bridging
  --l1ChainId <id>            L1 chain ID (default: 31337 for sandbox)
  --adminSecretKey <key>      Admin account secret key (hex)
  --operatorPrivateKey <hex>  Operator Grumpkin private key for ObsidionFPC (32-byte hex)
  --certChainVkeyHash <hex>  Cert chain vkey hash for ObsidionFPC (default: 0x0)
  --portalAddress <hex>       L1 ObsidionTokenPortal address for bridge (default: EthAddress.ZERO)
  --registryPath <path>       Path to deployed-contracts.json
  -h, --help                  Show this help message

Available Contracts:
  sponsorFPC, obsidionFPC, webauthnModule, devModule, emailRegistry, identityRegistry,
  sendToEmail, obsidionAccount, USDC, DAI, WETH, tokenDripper

Environment Variables:
  ADMIN_SECRET_KEY      Secret key for admin account
  GOOGLE_CLIENT_ID      Google OAuth client ID
  BACKEND_URL           Backend URL for email registry
  L1_MNEMONIC           L1 wallet mnemonic

Examples:
  # Full sandbox deployment
  pnpm run:deploy -n sandbox --version 0.6.0

  # Deploy only email registry on testnet
  pnpm run:deploy -n testnet --version 0.6.0 --includes emailRegistry

  # Deploy all except tokens
  pnpm run:deploy -n sandbox --version 0.6.0 --excludes USDC,DAI,WETH

  # Upload artifacts only
  pnpm run:deploy -n testnet --version 0.6.0 --artifactMode uploadOnly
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
const network = values.network as "sandbox" | "testnet" | "mainnet"
if (!["sandbox", "testnet", "mainnet"].includes(network)) {
  console.error(`Error: Invalid network "${network}". Must be sandbox, testnet, or mainnet`)
  process.exit(1)
}

// Validate artifactMode
const artifactMode = values.artifactMode as ArtifactMode
if (!["skip", "upload", "uploadOnly"].includes(artifactMode)) {
  console.error(`Error: Invalid artifactMode "${artifactMode}". Must be skip, upload, or uploadOnly`)
  process.exit(1)
}

// Parse comma-separated values for includes/excludes
const includes = values.includes?.flatMap((v) => String(v).split(",")) as DeployableContract[] | undefined
const excludes = values.excludes?.flatMap((v) => String(v).split(",")) as DeployableContract[] | undefined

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
      artifactMode,
      deployLocalTokens: Boolean(values.deployTokens),
      l1RpcUrl: values.l1RpcUrl ? String(values.l1RpcUrl) : undefined,
      l1ChainId: values.l1ChainId ? parseInt(String(values.l1ChainId), 10) : undefined,
      adminSecretKey: values.adminSecretKey ? Fr.fromString(String(values.adminSecretKey)) : undefined,
      adminSalt: values.adminSalt ? Fr.fromString(String(values.adminSalt)) : undefined,
      registryPath: values.registryPath ? String(values.registryPath) : undefined,
      sponsoredFpcAddress: values.sponsoredFpcAddress ? String(values.sponsoredFpcAddress) : undefined,
      operatorPrivateKey: values.operatorPrivateKey ? String(values.operatorPrivateKey) : undefined,
      certChainVkeyHash: values.certChainVkeyHash ? Fr.fromString(String(values.certChainVkeyHash)) : undefined,
      portalAddress: values.portalAddress ? String(values.portalAddress) : undefined,
    })

    // Exit with error code if there were errors
    if (summary.errors.length > 0) {
      console.error(`\n⚠️  Deployment completed with ${summary.errors.length} error(s)`)
      process.exit(1)
    }

    console.log("\n✅ Deployment completed successfully!")
    process.exit(0)
  } catch (error) {
    console.error("\n❌ Deployment failed:", error)
    process.exit(1)
  }
}

main()
