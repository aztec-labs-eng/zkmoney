#!/usr/bin/env tsx
/**
 * Initialize ObsidionTokenPortal on Sepolia
 *
 * Links the L1 portal to the L2 bridge by calling initialize() with:
 *   - Aztec registry address (fetched from the Aztec testnet node)
 *   - ERC20 token address (from Sepolia deployment)
 *   - L2 bridge address (from Aztec testnet deployment)
 *
 * Prerequisites:
 *   1. L1 contracts deployed: pnpm deploy:sepolia
 *   2. L2 bridge deployed on Aztec testnet
 *   3. .env configured with SEPOLIA_RPC_URL, DEPLOYER_PRIVATE_KEY, AZTEC_NODE_URL
 *
 * Usage: pnpm initialize:sepolia
 */

import dotenv from "dotenv"
dotenv.config()

import { createPublicClient, createWalletClient, http, formatEther, type Address } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import { readFileSync, existsSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

import { initializePortal } from "../src/deploy.js"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { L1_CHAIN_ID, TESTNET_NODE_URL } from "@obsidion/core/constants"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

async function main() {
  console.log("\n" + "=".repeat(60))
  console.log("  Initialize ObsidionTokenPortal — Sepolia")
  console.log("=".repeat(60))

  // ── Config ────────────────────────────────────────────────────────────────

  const rpcUrl = process.env.SEPOLIA_RPC_URL
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY as `0x${string}` | undefined
  const aztecNodeUrl = process.env.AZTEC_NODE_URL ?? TESTNET_NODE_URL
  const l2BridgeAddress = process.env.L2_BRIDGE_ADDRESS as AztecAddress | undefined

  if (!rpcUrl) {
    console.error("  ERROR: SEPOLIA_RPC_URL not set in .env")
    process.exit(1)
  }
  if (!deployerKey) {
    console.error("  ERROR: DEPLOYER_PRIVATE_KEY not set in .env")
    process.exit(1)
  }
  if (!l2BridgeAddress) {
    console.error("  ERROR: L2_BRIDGE_ADDRESS not set in .env")
    console.error("  This is the Aztec L2 bridge address (bytes32)")
    process.exit(1)
  }

  // ── Load L1 deployment ────────────────────────────────────────────────────

  const deploymentPath = join(__dirname, "..", "sepolia-deployment.json")
  if (!existsSync(deploymentPath)) {
    console.error("  ERROR: sepolia-deployment.json not found")
    console.error("  Run 'pnpm deploy:sepolia' first")
    process.exit(1)
  }

  const deployment = JSON.parse(readFileSync(deploymentPath, "utf-8"))
  const portalAddress = deployment.contracts.tokenPortal as Address
  const tokenAddress = deployment.contracts.mockERC20 as Address

  console.log(`\n  Portal:       ${portalAddress}`)
  console.log(`  Token:        ${tokenAddress}`)
  console.log(`  L2 Bridge:    ${l2BridgeAddress}`)
  console.log(`  Aztec Node:   ${aztecNodeUrl}`)

  // ── Fetch Aztec registry address from node ────────────────────────────────

  console.log("\n  Fetching Aztec registry address from node...")

  const nodeInfoRes = await fetch(aztecNodeUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "node_getNodeInfo",
      params: [],
      id: 1,
    }),
  })

  const nodeInfo = await nodeInfoRes.json()
  const registryAddress = nodeInfo.result?.l1ContractAddresses?.registryAddress as
    | Address
    | undefined

  if (!registryAddress) {
    console.error("  ERROR: Could not fetch registry address from Aztec node")
    console.error("  Response:", JSON.stringify(nodeInfo, null, 2))
    process.exit(1)
  }

  console.log(`  Registry:     ${registryAddress}`)

  // ── Create L1 clients ─────────────────────────────────────────────────────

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

  const balance = await publicClient.getBalance({ address: account.address })
  console.log(`\n  Deployer:     ${account.address}`)
  console.log(`  Balance:      ${formatEther(balance)} ETH`)

  // ── Initialize portal ─────────────────────────────────────────────────────

  console.log("")
  await initializePortal(
    walletClient as unknown as Parameters<typeof initializePortal>[0],
    publicClient as unknown as Parameters<typeof initializePortal>[1],
    portalAddress,
    registryAddress,
    tokenAddress,
    l2BridgeAddress,
  )

  // ── Done ──────────────────────────────────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("  Portal Initialized Successfully")
  console.log("=".repeat(60))
  console.log("")
  console.log(`  Portal:       ${portalAddress}`)
  console.log(`  Registry:     ${registryAddress}`)
  console.log(`  Token (L1):   ${tokenAddress}`)
  console.log(`  Bridge (L2):  ${l2BridgeAddress}`)
  console.log("")
  console.log("  The L1↔L2 bridge is now fully linked.")
  console.log(`  Etherscan: https://sepolia.etherscan.io/address/${portalAddress}`)
  console.log("")
}

main().catch((error) => {
  console.error("\nInitialization failed:", error)
  process.exit(1)
})
