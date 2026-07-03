#!/usr/bin/env tsx
/**
 * Fund an address on local Anvil — sends ETH and mints MockERC20 test tokens.
 *
 * Usage: pnpm mint:anvil -- <recipient>
 *    or: MINT_TO=0x... pnpm mint:anvil
 *
 * Environment:
 *   ANVIL_RPC_URL        — Anvil RPC (default: http://localhost:8545)
 *   FUNDER_PRIVATE_KEY   — Account to pay from (default: anvil account 0)
 *   TOKEN_ADDRESS        — MockERC20 address (default: read from
 *                          backend/address-registry/deployed-contracts.json
 *                          under l1Addresses.sandbox.token)
 *   MINT_TO              — Recipient address (required unless passed as arg)
 *   MINT_AMOUNT          — Token amount in wei (default: 1000e6 = 1000 MOCK)
 *   ETH_AMOUNT           — ETH amount in wei (default: 1e18 = 1 ETH; 0 to skip)
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  formatUnits,
  parseEther,
  isAddress,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { L1_RPC_URL } from "@obsidion/core/constants"
import { foundry } from "viem/chains"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

import { mintTestTokens, MOCK_TOKEN_DECIMALS } from "../src/deploy.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// Anvil's default first account (10000 ETH)
const DEFAULT_ANVIL_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex

function readSandboxTokenAddress(): Address {
  const registryPath = join(
    __dirname,
    "..",
    "..",
    "backend",
    "address-registry",
    "deployed-contracts.json",
  )
  const registry = JSON.parse(readFileSync(registryPath, "utf-8"))
  const token = registry?.l1Addresses?.sandbox?.token
  if (!token || !isAddress(token)) {
    throw new Error(
      `Could not read l1Addresses.sandbox.token from ${registryPath} — set TOKEN_ADDRESS env var`,
    )
  }
  return token as Address
}

async function main() {
  const rpcUrl = process.env.ANVIL_RPC_URL ?? L1_RPC_URL.LOCAL
  const funderKey = (process.env.FUNDER_PRIVATE_KEY as Hex | undefined) ?? DEFAULT_ANVIL_KEY
  const mintTo = (process.env.MINT_TO ??
    process.argv.slice(2).find((arg) => arg !== "--" && isAddress(arg))) as Address | undefined
  const mintAmount = BigInt(process.env.MINT_AMOUNT ?? "1000000000") // 1000e6
  const ethAmount = BigInt(process.env.ETH_AMOUNT ?? parseEther("1").toString())

  if (!mintTo || !isAddress(mintTo)) {
    console.error("Set MINT_TO env var or pass recipient as first argument")
    process.exit(1)
  }

  const tokenAddress =
    (process.env.TOKEN_ADDRESS as Address | undefined) ?? readSandboxTokenAddress()

  const account = privateKeyToAccount(funderKey)
  const publicClient = createPublicClient({ chain: foundry, transport: http(rpcUrl) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(rpcUrl) })

  const chainId = await publicClient.getChainId()
  console.log(`RPC:       ${rpcUrl}  (chainId=${chainId})`)
  console.log(`Funder:    ${account.address}`)
  console.log(`Recipient: ${mintTo}`)
  console.log(`Token:     ${tokenAddress}`)

  if (ethAmount > 0n) {
    console.log(`\nSending ${formatEther(ethAmount)} ETH...`)
    const hash = await walletClient.sendTransaction({ to: mintTo, value: ethAmount })
    await publicClient.waitForTransactionReceipt({ hash })
    const balance = await publicClient.getBalance({ address: mintTo })
    console.log(`  tx:        ${hash}`)
    console.log(`  balance:   ${formatEther(balance)} ETH`)
  } else {
    console.log("\nSkipping ETH transfer (ETH_AMOUNT=0)")
  }

  if (mintAmount > 0n) {
    console.log(`\nMinting ${formatUnits(mintAmount, MOCK_TOKEN_DECIMALS)} MOCK...`)
    await mintTestTokens(
      walletClient as unknown as Parameters<typeof mintTestTokens>[0],
      publicClient as unknown as Parameters<typeof mintTestTokens>[1],
      tokenAddress,
      mintTo,
      mintAmount,
    )
    console.log(`  Done.`)
  } else {
    console.log("\nSkipping token mint (MINT_AMOUNT=0)")
  }
}

main().catch((e) => {
  console.error("mint-anvil failed:", e)
  process.exit(1)
})
