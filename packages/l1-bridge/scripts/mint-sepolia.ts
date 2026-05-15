#!/usr/bin/env tsx
/**
 * Mint test tokens on Sepolia
 *
 * Usage: pnpm mint:sepolia
 *
 * Environment:
 *   SEPOLIA_RPC_URL       — Sepolia RPC
 *   DEPLOYER_PRIVATE_KEY  — Account with mint privileges
 *   MINT_TO               — Recipient address (default: deployer)
 *   MINT_AMOUNT           — Amount in wei (default: 1000e6)
 */

import dotenv from "dotenv"
dotenv.config()

import { createPublicClient, createWalletClient, http, formatUnits, type Address, Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import { readFileSync, existsSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

import { mintTestTokens, MOCK_TOKEN_DECIMALS } from "../src/deploy.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

async function main() {
  const rpcUrl = process.env.SEPOLIA_RPC_URL
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY as Hex | undefined
  const mintTo = (process.env.MINT_TO ?? undefined) as Address | undefined
  const mintAmount = BigInt(process.env.MINT_AMOUNT ?? "1000000000") // 1000e6

  if (!rpcUrl || !deployerKey) {
    console.error("Set SEPOLIA_RPC_URL and DEPLOYER_PRIVATE_KEY in .env")
    process.exit(1)
  }

  const deploymentPath = join(
    __dirname,
    "..",
    "..",
    "backend",
    "address-registry",
    "deployed-contracts.json",
  )
  if (!existsSync(deploymentPath)) {
    console.error(`deployed-contracts.json not found at ${deploymentPath}`)
    process.exit(1)
  }
  const deployment = JSON.parse(readFileSync(deploymentPath, "utf-8"))
  const tokenAddress = deployment?.l1Addresses?.testnet?.token as Address | undefined
  if (!tokenAddress) {
    console.error("l1Addresses.testnet.token missing from deployed-contracts.json")
    process.exit(1)
  }

  const account = privateKeyToAccount(deployerKey)
  const recipient = mintTo ?? account.address

  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) })
  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) })

  console.log(`Minting ${formatUnits(mintAmount, MOCK_TOKEN_DECIMALS)} tokens`)
  console.log(`  Token:     ${tokenAddress}`)
  console.log(`  Recipient: ${recipient}`)

  await mintTestTokens(
    walletClient as unknown as Parameters<typeof mintTestTokens>[0],
    publicClient as unknown as Parameters<typeof mintTestTokens>[1],
    tokenAddress,
    recipient,
    mintAmount,
  )

  console.log(`  Done.`)
}

main().catch((e) => {
  console.error("Mint failed:", e)
  process.exit(1)
})
