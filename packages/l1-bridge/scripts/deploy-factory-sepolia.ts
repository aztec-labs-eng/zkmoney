#!/usr/bin/env tsx
/**
 * Deploy ONLY the StealthDepositFactory to Sepolia.
 *
 * Why this exists (vs. deploy-sepolia.ts / deployBridgeContracts / the
 * deploy_l1 workflow flag, which are all-or-nothing — TEEPortal + MockERC20 +
 * StealthDepositFactory together):
 *
 *   #323 changed the StealthDeposit creation bytecode (foundry.toml:
 *   bytecode_hash="none", cbor_metadata=false). That bytecode is embedded in
 *   the StealthDepositFactory AND feeds every CREATE2 deposit address, so the
 *   on-chain factory must be redeployed for client/relayer-derived addresses to
 *   match what the factory actually deploys.
 *
 *   The TEEPortal and the L1 token are oxide/upstream-managed — their bytecode
 *   comes from oxide and there has been no new oxide deployment, so they must
 *   NOT be redeployed. Only the factory is ours.
 *
 * The StealthDepositFactory constructor takes no args; token + portal are
 * passed per-deploy by the relayer, so deploying it standalone is safe.
 *
 * After this runs: set l1Addresses.<network>.factory to the printed address in
 * the address registry (e.g. the S3-hosted addresses/<version>.json + a
 * CloudFront invalidation), then restart the relayer so it re-reads the
 * registry. Nothing else in the registry changes.
 *
 * Prereqs:
 *   - forge build  (so out/StealthDepositFactory.sol/StealthDepositFactory.json exists)
 *   - env: L1_RPC_URL (or SEPOLIA_RPC_URL), DEPLOYER_PRIVATE_KEY (or L1_PRIVATE_KEY)
 *   - the deployer EOA funded with Sepolia ETH
 *
 * Usage: tsx scripts/deploy-factory-sepolia.ts   (or `pnpm deploy:factory:sepolia`)
 */

import dotenv from "dotenv"
import { createPublicClient, createWalletClient, http, formatEther, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import { readFileSync, existsSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

dotenv.config()

const __dirname = dirname(fileURLToPath(import.meta.url))

async function main() {
  const rpcUrl = process.env.L1_RPC_URL ?? process.env.SEPOLIA_RPC_URL
  const rawKey = process.env.DEPLOYER_PRIVATE_KEY ?? process.env.L1_PRIVATE_KEY
  if (!rpcUrl) throw new Error("L1_RPC_URL (or SEPOLIA_RPC_URL) is required")
  if (!rawKey) throw new Error("DEPLOYER_PRIVATE_KEY (or L1_PRIVATE_KEY) is required")
  const deployerKey = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex

  const artifactPath = join(
    __dirname,
    "..",
    "out",
    "StealthDepositFactory.sol",
    "StealthDepositFactory.json",
  )
  if (!existsSync(artifactPath)) {
    throw new Error(
      `Missing artifact ${artifactPath} — run \`forge build\` in packages/l1-bridge first`,
    )
  }
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8"))
  const abi = artifact.abi
  const bytecode = (artifact.bytecode?.object ?? artifact.bytecode) as Hex
  if (!bytecode || bytecode === "0x") throw new Error("Artifact has empty bytecode")

  const account = privateKeyToAccount(deployerKey)
  const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) })
  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) })

  const chainId = await publicClient.getChainId()
  if (chainId !== L1_CHAIN_ID.SEPOLIA) {
    throw new Error(`Expected Sepolia (${L1_CHAIN_ID.SEPOLIA}), got chain ${chainId}`)
  }
  const balance = await publicClient.getBalance({ address: account.address })
  console.log(`Chain:    ${chainId} (Sepolia)`)
  console.log(`Deployer: ${account.address}`)
  console.log(`Balance:  ${formatEther(balance)} ETH`)
  console.log(`Bytecode: ${bytecode.length / 2 - 1} bytes`)

  console.log("\nDeploying StealthDepositFactory (no constructor args)...")
  const hash = await walletClient.deployContract({ abi, bytecode, args: [] })
  console.log(`tx: ${hash}`)
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error(`Deploy failed: status=${receipt.status}`)
  }

  console.log(`\n✅ StealthDepositFactory deployed at: ${receipt.contractAddress}`)
  console.log(`   https://sepolia.etherscan.io/address/${receipt.contractAddress}`)
  console.log(
    `\nNext: set l1Addresses.<network>.factory = ${receipt.contractAddress} in the address ` +
      `registry (S3 addresses/<version>.json + CloudFront invalidation), then restart the relayer.`,
  )
}

main().catch((error) => {
  console.error("\nFactory deploy failed:", error)
  process.exit(1)
})
