#!/usr/bin/env tsx
/**
 * Sepolia Deployment Script for L1 Bridge Contracts
 *
 * Deploys MockERC20, MockPredicate, TEEPortal (uninitialized), and
 * StealthDepositFactory to Ethereum Sepolia testnet.
 *
 * The portal is deployed but NOT initialized — call initializePortal()
 * separately once the L2 AssertedTokenContract exists on Aztec Sepolia.
 *
 * Prerequisites:
 *   1. Build contracts: cd packages/l1-bridge && forge build
 *   2. Create .env with: SEPOLIA_RPC_URL, DEPLOYER_PRIVATE_KEY, and the
 *      Aztec Sepolia L1 wiring (AZTEC_REGISTRY, AZTEC_ROLLUP, AZTEC_INBOX,
 *      AZTEC_OUTBOX, AZTEC_ROLLUP_VERSION). Source those from the Aztec
 *      Sepolia rollup deployment.
 *   3. Fund the deployer with Sepolia ETH
 *
 * Usage: pnpm deploy:sepolia
 */

import dotenv from "dotenv"
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  formatUnits,
  type Address,
  Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import { writeFileSync, existsSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

dotenv.config()

import { deployBridgeContracts, mintTestTokens, MOCK_TOKEN_DECIMALS } from "../src/deploy.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

function header(title: string) {
  console.log("\n" + "=".repeat(60))
  console.log(`  ${title}`)
  console.log("=".repeat(60))
}

async function main() {
  console.log("\n" + "=".repeat(60))
  console.log("  L1 Bridge — Sepolia Deployment")
  console.log("=".repeat(60))

  // ── Phase 0: Validate config ──────────────────────────────────────────────

  header("Phase 0: Config Validation")

  const rpcUrl = process.env.SEPOLIA_RPC_URL
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY as Hex | undefined

  if (!rpcUrl) {
    console.error("  ERROR: SEPOLIA_RPC_URL not set in .env")
    process.exit(1)
  }
  if (!deployerKey) {
    console.error("  ERROR: DEPLOYER_PRIVATE_KEY not set in .env")
    process.exit(1)
  }

  console.log(`  RPC URL: ${rpcUrl}`)
  console.log("  Config OK")

  // ── Phase 1: Create clients ───────────────────────────────────────────────

  header("Phase 1: Connect to Sepolia")

  const account = privateKeyToAccount(deployerKey)
  const publicClient = createPublicClient({
    chain: sepolia,
    transport: http(rpcUrl),
  })
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http(rpcUrl),
  })

  const chainId = await publicClient.getChainId()
  if (chainId !== L1_CHAIN_ID.SEPOLIA) {
    console.error(`  ERROR: Expected Sepolia (chain ${L1_CHAIN_ID.SEPOLIA}), got chain ${chainId}`)
    process.exit(1)
  }
  console.log(`  Chain ID: ${chainId} (Sepolia)`)
  console.log(`  Deployer: ${account.address}`)

  // ── Phase 2: Check balance ────────────────────────────────────────────────

  header("Phase 2: Balance Check")

  const balance = await publicClient.getBalance({ address: account.address })
  console.log(`  Balance: ${formatEther(balance)} ETH`)

  if (balance < 50000000000000000n) {
    // < 0.05 ETH
    console.error("  WARNING: Balance is low (< 0.05 ETH). Deployment may fail.")
    console.error("  Get Sepolia ETH from:")
    console.error("    https://www.alchemy.com/faucets/ethereum-sepolia")
    console.error("    https://faucets.chain.link/sepolia")
  }

  // ── Phase 3: Check artifacts ──────────────────────────────────────────────

  header("Phase 3: Artifact Check")

  const artifactsDir = join(__dirname, "..", "out")
  const requiredArtifacts = [
    "BridgePolicy.sol/BridgePolicy.json",
    "TEEPortal.sol/TEEPortal.json",
    "MockPredicate.sol/MockPredicate.json",
    "StealthDepositFactory.sol/StealthDepositFactory.json",
    "StealthDeposit.t.sol/MockERC20.json",
  ]

  for (const artifact of requiredArtifacts) {
    const path = join(artifactsDir, artifact)
    if (!existsSync(path)) {
      console.error(`  ERROR: Missing artifact: ${artifact}`)
      console.error("  Build contracts first: cd packages/l1-bridge && forge build")
      process.exit(1)
    }
  }
  console.log("  All artifacts found")

  // ── Phase 4: Deploy contracts ─────────────────────────────────────────────

  header("Phase 4: Deploy Contracts")

  const aztecRegistry = process.env.AZTEC_REGISTRY as Address | undefined
  const aztecRollup = process.env.AZTEC_ROLLUP as Address | undefined
  const aztecInbox = process.env.AZTEC_INBOX as Address | undefined
  const aztecOutbox = process.env.AZTEC_OUTBOX as Address | undefined
  const aztecRollupVersionRaw = process.env.AZTEC_ROLLUP_VERSION
  if (!aztecRegistry || !aztecRollup || !aztecInbox || !aztecOutbox || !aztecRollupVersionRaw) {
    console.error(
      "  ERROR: Missing one or more required env vars: AZTEC_REGISTRY, AZTEC_ROLLUP, AZTEC_INBOX, AZTEC_OUTBOX, AZTEC_ROLLUP_VERSION.",
    )
    process.exit(1)
  }

  const deployment = await deployBridgeContracts(
    walletClient as unknown as Parameters<typeof deployBridgeContracts>[0],
    publicClient as unknown as Parameters<typeof deployBridgeContracts>[1],
    {
      registry: aztecRegistry,
      rollup: aztecRollup,
      inbox: aztecInbox,
      outbox: aztecOutbox,
      rollupVersion: BigInt(aztecRollupVersionRaw),
    },
  )

  console.log("\n  Contracts deployed:")
  console.log(`    MockERC20:             ${deployment.testToken}`)
  console.log(`    MockPredicate:         ${deployment.mockPredicate}`)
  console.log(`    TEEPortal:             ${deployment.tokenPortal} (not initialized)`)
  console.log(`    StealthDepositFactory: ${deployment.stealthDepositFactory}`)

  // ── Phase 5: Mint test tokens (optional) ──────────────────────────────────

  if (process.env.MINT_TOKENS === "true") {
    header("Phase 5: Mint Test Tokens")

    const mintAmount = BigInt(process.env.MINT_AMOUNT ?? "1000000000") // default 1000e6
    await mintTestTokens(
      walletClient as unknown as Parameters<typeof mintTestTokens>[0],
      publicClient as unknown as Parameters<typeof mintTestTokens>[1],
      deployment.testToken,
      account.address,
      mintAmount,
    )
    console.log(
      `  Minted ${formatUnits(mintAmount, MOCK_TOKEN_DECIMALS)} tokens to ${account.address}`,
    )
  }

  // ── Phase 6: Write output ─────────────────────────────────────────────────

  header("Phase 6: Save Deployment")

  const output = {
    network: "sepolia",
    chainId: L1_CHAIN_ID.SEPOLIA,
    deployer: account.address,
    timestamp: new Date().toISOString(),
    contracts: {
      mockERC20: deployment.testToken,
      tokenPortal: deployment.tokenPortal,
      stealthDepositFactory: deployment.stealthDepositFactory,
    },
  }

  const outputPath = join(__dirname, "..", "sepolia-deployment.json")
  writeFileSync(outputPath, JSON.stringify(output, null, 2) + "\n")
  console.log(`  Written to: ${outputPath}`)

  // ── Summary ───────────────────────────────────────────────────────────────

  console.log("\n")
  console.log("============================================")
  console.log("  Sepolia Deployment Complete")
  console.log("============================================")
  console.log("")
  console.log("Contracts:")
  console.log(`  MockERC20:             ${deployment.testToken}`)
  console.log(`  TEEPortal:             ${deployment.tokenPortal}`)
  console.log(`  StealthDepositFactory: ${deployment.stealthDepositFactory}`)
  console.log("")
  console.log("Next steps:")
  console.log("  1. Deploy L2 AssertedTokenContract on Aztec Sepolia testnet")
  console.log("  2. Call initializePortal() with the L2 bridge address")
  console.log(
    "  3. Run ENS resolver deploy: cd packages/backend/ens-gateway && pnpm deploy:sepolia",
  )
  console.log("")
  console.log(`Etherscan: https://sepolia.etherscan.io/address/${deployment.tokenPortal}`)
  console.log("")
}

main().catch((error) => {
  console.error("\nDeployment failed:", error)
  process.exit(1)
})
