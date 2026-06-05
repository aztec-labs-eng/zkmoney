#!/usr/bin/env tsx
/**
 * Mint test tokens to a fixed set of recipients on Sepolia.
 *
 * Usage: pnpm tsx scripts/mint-to-recipients.ts
 *
 * Environment:
 *   SEPOLIA_RPC_URL       — Sepolia RPC (falls back to .env)
 *   DEPLOYER_PRIVATE_KEY  — Account with mint privileges
 *   TOKEN_ADDRESS         — ERC20 token to mint
 *   RECIPIENTS            — comma-separated recipient addresses
 *   MINT_TOKENS           — whole-token amount per recipient (default 1000)
 */

import dotenv from "dotenv"
dotenv.config()

import {
  createPublicClient,
  createWalletClient,
  http,
  formatUnits,
  parseUnits,
  getContract,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"

const MINT_ABI = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
] as const

async function main() {
  const rpcUrl = process.env.SEPOLIA_RPC_URL
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY as Hex | undefined
  const tokenAddress = process.env.TOKEN_ADDRESS as Address | undefined
  const recipients = (process.env.RECIPIENTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean) as Address[]
  const wholeTokens = process.env.MINT_TOKENS ?? "1000"

  if (!rpcUrl || !deployerKey || !tokenAddress || recipients.length === 0) {
    console.error("Set SEPOLIA_RPC_URL, DEPLOYER_PRIVATE_KEY, TOKEN_ADDRESS, RECIPIENTS")
    process.exit(1)
  }

  const account = privateKeyToAccount(deployerKey)
  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) })
  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) })

  const token = getContract({
    address: tokenAddress,
    abi: MINT_ABI,
    client: { public: publicClient, wallet: walletClient },
  })

  const [decimals, symbol] = await Promise.all([token.read.decimals(), token.read.symbol()])
  const amount = parseUnits(wholeTokens, decimals)

  console.log(`Minting ${wholeTokens} ${symbol} (${formatUnits(amount, decimals)}) to each recipient`)
  console.log(`  Token:  ${tokenAddress}`)
  console.log(`  Minter: ${account.address}`)

  for (const recipient of recipients) {
    const hash = await token.write.mint([recipient, amount], {
      account,
      chain: walletClient.chain!,
    })
    console.log(`  -> ${recipient}  tx: ${hash}`)
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    const bal = await token.read.balanceOf([recipient])
    console.log(
      `     status=${receipt.status}  block=${receipt.blockNumber}  balance=${formatUnits(bal, decimals)} ${symbol}`,
    )
    console.log(`     https://sepolia.etherscan.io/tx/${hash}`)
  }

  console.log("Done.")
}

main().catch((e) => {
  console.error("Mint failed:", e)
  process.exit(1)
})
