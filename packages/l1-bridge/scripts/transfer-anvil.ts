#!/usr/bin/env tsx
/**
 * Fund an admin on local Anvil, then transfer MockERC20 test tokens to a recipient.
 *
 * Step 1 (funder): mint tokens + send ETH gas to admin
 * Step 2 (admin):  ERC20 transfer to recipient
 *
 * Usage: pnpm transfer:anvil -- <recipient>
 *    or: TRANSFER_TO=0x... pnpm transfer:anvil
 *
 * Environment:
 *   ANVIL_RPC_URL        — Anvil RPC (default: http://localhost:8545)
 *   FUNDER_PRIVATE_KEY   — Mints/pays gas (default: anvil account 0)
 *   ADMIN_PRIVATE_KEY    — Sends the transfer (default: anvil account 1)
 *   TOKEN_ADDRESS        — MockERC20 address (default: read from
 *                          backend/address-registry/deployed-contracts.json
 *                          under l1Addresses.sandbox.token)
 *   TRANSFER_TO          — Recipient address (required unless passed as arg)
 *   TRANSFER_AMOUNT      — Token amount in wei (default: 1000e6 = 1000 MOCK)
 *   MINT_AMOUNT          — Amount minted to admin (default: TRANSFER_AMOUNT)
 *   ADMIN_ETH_AMOUNT     — ETH sent to admin for gas (default: 0.1 ETH; 0 to skip)
 *   RECIPIENT_ETH_AMOUNT — ETH sent to recipient from funder (default: 0, skip)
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

import {
  mintTestTokens,
  transferTestTokens,
  MOCK_TOKEN_DECIMALS,
} from "../src/deploy.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// Anvil default accounts 0 (funder) and 1 (admin/depositor)
const DEFAULT_FUNDER_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex
const DEFAULT_ADMIN_KEY =
  "0x59c6995e998f97a5a0044966f0949e9d3e35eef219b0822f6c9c0883fa48307b" as Hex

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
  const funderKey = (process.env.FUNDER_PRIVATE_KEY as Hex | undefined) ?? DEFAULT_FUNDER_KEY
  const adminKey = (process.env.ADMIN_PRIVATE_KEY as Hex | undefined) ?? DEFAULT_ADMIN_KEY
  const transferTo = (process.env.TRANSFER_TO ??
    process.argv.slice(2).find((arg) => arg !== "--" && isAddress(arg))) as Address | undefined
  const transferAmount = BigInt(process.env.TRANSFER_AMOUNT ?? "1000000000") // 1000e6
  const mintAmount = BigInt(process.env.MINT_AMOUNT ?? transferAmount.toString())
  const adminEthAmount = BigInt(process.env.ADMIN_ETH_AMOUNT ?? parseEther("0.1").toString())
  const recipientEthAmount = BigInt(process.env.RECIPIENT_ETH_AMOUNT ?? "0")

  if (!transferTo || !isAddress(transferTo)) {
    console.error("Set TRANSFER_TO env var or pass recipient as first argument")
    process.exit(1)
  }

  if (mintAmount < transferAmount) {
    console.error(
      `MINT_AMOUNT (${mintAmount}) must be >= TRANSFER_AMOUNT (${transferAmount}) so admin can send the transfer`,
    )
    process.exit(1)
  }

  const tokenAddress =
    (process.env.TOKEN_ADDRESS as Address | undefined) ?? readSandboxTokenAddress()

  const funderAccount = privateKeyToAccount(funderKey)
  const adminAccount = privateKeyToAccount(adminKey)
  const publicClient = createPublicClient({ chain: foundry, transport: http(rpcUrl) })
  const funderWallet = createWalletClient({
    account: funderAccount,
    chain: foundry,
    transport: http(rpcUrl),
  })
  const adminWallet = createWalletClient({
    account: adminAccount,
    chain: foundry,
    transport: http(rpcUrl),
  })

  const chainId = await publicClient.getChainId()
  console.log(`RPC:       ${rpcUrl}  (chainId=${chainId})`)
  console.log(`Funder:    ${funderAccount.address}`)
  console.log(`Admin:     ${adminAccount.address}`)
  console.log(`Recipient: ${transferTo}`)
  console.log(`Token:     ${tokenAddress}`)

  if (adminEthAmount > 0n) {
    console.log(`\nSending ${formatEther(adminEthAmount)} ETH to admin for gas...`)
    const hash = await funderWallet.sendTransaction({
      to: adminAccount.address,
      value: adminEthAmount,
    })
    await publicClient.waitForTransactionReceipt({ hash })
    const balance = await publicClient.getBalance({ address: adminAccount.address })
    console.log(`  tx:      ${hash}`)
    console.log(`  balance: ${formatEther(balance)} ETH`)
  } else {
    console.log("\nSkipping admin ETH transfer (ADMIN_ETH_AMOUNT=0)")
  }

  if (mintAmount > 0n) {
    console.log(`\nMinting ${formatUnits(mintAmount, MOCK_TOKEN_DECIMALS)} MOCK to admin...`)
    await mintTestTokens(
      funderWallet as unknown as Parameters<typeof mintTestTokens>[0],
      publicClient as unknown as Parameters<typeof mintTestTokens>[1],
      tokenAddress,
      adminAccount.address,
      mintAmount,
    )
    console.log(`  Done.`)
  } else {
    console.error("MINT_AMOUNT must be > 0")
    process.exit(1)
  }

  if (transferAmount > 0n) {
    console.log(
      `\nTransferring ${formatUnits(transferAmount, MOCK_TOKEN_DECIMALS)} MOCK from admin to recipient...`,
    )
    const hash = await transferTestTokens(
      adminWallet as unknown as Parameters<typeof transferTestTokens>[0],
      publicClient as unknown as Parameters<typeof transferTestTokens>[1],
      tokenAddress,
      transferTo,
      transferAmount,
    )
    console.log(`  tx: ${hash}`)
  } else {
    console.log("\nSkipping token transfer (TRANSFER_AMOUNT=0)")
  }

  if (recipientEthAmount > 0n) {
    console.log(`\nSending ${formatEther(recipientEthAmount)} ETH to recipient...`)
    const hash = await funderWallet.sendTransaction({ to: transferTo, value: recipientEthAmount })
    await publicClient.waitForTransactionReceipt({ hash })
    const balance = await publicClient.getBalance({ address: transferTo })
    console.log(`  tx:      ${hash}`)
    console.log(`  balance: ${formatEther(balance)} ETH`)
  }

  const recipientTokenBalance = (await publicClient.readContract({
    address: tokenAddress,
    abi: [
      {
        type: "function",
        name: "balanceOf",
        stateMutability: "view",
        inputs: [{ name: "account", type: "address" }],
        outputs: [{ type: "uint256" }],
      },
    ],
    functionName: "balanceOf",
    args: [transferTo],
  })) as bigint

  console.log(
    `\nRecipient token balance: ${formatUnits(recipientTokenBalance, MOCK_TOKEN_DECIMALS)} MOCK`,
  )
}

main().catch((e) => {
  console.error("transfer-anvil failed:", e)
  process.exit(1)
})
