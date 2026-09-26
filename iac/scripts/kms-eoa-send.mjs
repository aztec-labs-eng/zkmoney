#!/usr/bin/env node
/**
 * kms-eoa-send.mjs — send ETH from a KMS-backed EOA on Sepolia.
 *
 * End-to-end proof that a kms-signing-key can actually sign and broadcast a
 * transaction: derive the address, sign the tx inside KMS, send it, wait for
 * the receipt.
 *
 * Usage:
 *   SEPOLIA_RPC_URL=https://… \
 *   node iac/scripts/kms-eoa-send.mjs <key-arn-or-id> <to-address> <amount-eth>
 *
 * Env:
 *   SEPOLIA_RPC_URL   Sepolia JSON-RPC endpoint (default: publicnode).
 *   AWS_REGION        Overrides the region parsed from the key ARN.
 *   AWS credentials   Standard SDK/CLI chain (profile / env / SSO / IMDS).
 *
 * BYOK note: the byok=true key can't sign until material is imported via
 * kms-import-material.sh — otherwise KMS returns KMSInvalidStateException.
 */

import { createRequire } from "node:module"
import { createKmsAccount, resolveRegion, deriveKmsAddress } from "./kms-eth.mjs"

const require = createRequire(new URL("../../packages/backend/account-service/package.json", import.meta.url))
const { createWalletClient, createPublicClient, http, parseEther, formatEther, isAddress } = require("viem")

const SEPOLIA_ID = 11155111
const RPC_URL = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"

const [keyId, to, amount] = process.argv.slice(2)
if (!keyId || !to || !amount) {
  console.error("Usage: kms-eoa-send.mjs <key-arn-or-id> <to-address> <amount-eth>")
  process.exit(1)
}
if (!isAddress(to)) {
  console.error(`Invalid recipient address: ${to}`)
  process.exit(1)
}

const region = resolveRegion(keyId)
const chain = {
  id: SEPOLIA_ID,
  name: "sepolia",
  nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
}

const publicClient = createPublicClient({ chain, transport: http(RPC_URL) })

// Refuse to touch anything that isn't Sepolia — these are prod keys.
const chainId = await publicClient.getChainId()
if (chainId !== SEPOLIA_ID) {
  console.error(`RPC chainId is ${chainId}, not Sepolia (${SEPOLIA_ID}). Refusing to send. Check SEPOLIA_RPC_URL.`)
  process.exit(1)
}

const from = deriveKmsAddress(keyId, region)
const balance = await publicClient.getBalance({ address: from })
console.error(`from:    ${from}`)
console.error(`balance: ${formatEther(balance)} ETH`)
console.error(`to:      ${to}`)
console.error(`amount:  ${amount} ETH`)

const value = parseEther(amount)
if (balance <= value) {
  console.error(`Insufficient balance to cover ${amount} ETH + gas. Fund ${from} on Sepolia first.`)
  process.exit(1)
}

const account = createKmsAccount({ keyId, region })
const wallet = createWalletClient({ account, chain, transport: http(RPC_URL) })

console.error("signing via KMS and broadcasting…")
const hash = await wallet.sendTransaction({ to, value })
console.error(`tx sent: ${hash}`)
console.error(`explorer: https://sepolia.etherscan.io/tx/${hash}`)

const receipt = await publicClient.waitForTransactionReceipt({ hash })
console.error(`status:  ${receipt.status}  block: ${receipt.blockNumber}  gasUsed: ${receipt.gasUsed}`)
console.error(`balance: ${formatEther(await publicClient.getBalance({ address: from }))} ETH`)

// tx hash on stdout for scripting; everything else on stderr.
console.log(hash)
