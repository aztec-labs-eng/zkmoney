#!/usr/bin/env tsx
/**
 * Sepolia: redeploy `StealthDepositFactory` from current source.
 *
 * Use when the on-chain factory was deployed with bytecode that has since
 * drifted from the current `packages/l1-bridge/contracts/StealthDeposit.sol`.
 * The factory bakes in `type(StealthDeposit).creationCode` at deploy time;
 * when the local source moves, the wallet's CREATE2 prediction (which uses
 * the current bytecode) diverges from where `factory.deploy(...)` actually
 * lands. Sweeps then fail with `CreateCollision` (or revert in the
 * StealthDeposit constructor when the wallet-computed address has no
 * forwarding logic).
 *
 * What this script does:
 *   1. Reads the deployer's address from RELAYER_PRIVATE_KEY_TESTNET.
 *   2. Deploys `StealthDepositFactory` (no constructor args) from the
 *      current Forge artifact at `out/StealthDepositFactory.sol/`.
 *   3. Sanity-checks: `factory.computeAddress(canonical args)` matches the
 *      wallet's `computeDepositAddress(canonical args)` — if not, the
 *      script fails loudly (the redeploy didn't fix the underlying drift).
 *   4. Prints the new address. Operator must then update
 *      `packages/backend/address-registry/deployed-contracts.json`
 *      manually (kept as a separate edit so the deploy stays
 *      side-effect-free wrt source control).
 *
 * Prerequisites:
 *   1. `cd packages/l1-bridge && forge build` (regenerates the artifact)
 *   2. `RELAYER_PRIVATE_KEY_TESTNET` in env (from
 *      `packages/backend/bridge-relayer/.env`) — same key the relayer
 *      uses to call `factory.deploy(...)` later
 *   3. Deployer funded with Sepolia ETH (~0.001 ETH typical)
 *
 * Usage: `RELAYER_PRIVATE_KEY_TESTNET=0x... pnpm tsx
 *          packages/l1-bridge/scripts/redeploy-stealth-factory-sepolia.ts`
 */

import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  createPublicClient,
  createWalletClient,
  http,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"

import { computeDepositAddress, loadStealthDepositBytecode } from "../src/create2.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const SEPOLIA_RPC_URL =
  process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"

function loadFactoryArtifact() {
  const path = join(__dirname, "..", "out", "StealthDepositFactory.sol", "StealthDepositFactory.json")
  return JSON.parse(readFileSync(path, "utf8")) as {
    abi: unknown[]
    bytecode: { object: Hex }
  }
}

async function main() {
  const pkRaw = process.env.RELAYER_PRIVATE_KEY_TESTNET
  if (!pkRaw) {
    throw new Error(
      "RELAYER_PRIVATE_KEY_TESTNET unset. Source it from " +
        "packages/backend/bridge-relayer/.env before running.",
    )
  }
  const pk = (pkRaw.startsWith("0x") ? pkRaw : `0x${pkRaw}`) as Hex
  const account = privateKeyToAccount(pk)

  const publicClient = createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC_URL) })
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http(SEPOLIA_RPC_URL),
  })

  console.log("Deployer:", account.address)
  const balance = await publicClient.getBalance({ address: account.address })
  console.log(`  balance: ${balance} wei (~${(Number(balance) / 1e18).toFixed(4)} ETH)`)
  if (balance < 100_000_000_000_000_000n) {
    console.warn("  (low balance — factory deploy needs ~0.001 ETH at typical Sepolia gas)")
  }

  const artifact = loadFactoryArtifact()
  console.log("Deploying StealthDepositFactory from current artifact...")
  const hash = await walletClient.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
  })
  console.log(`  deploy tx: ${hash}`)

  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  const factoryAddress = receipt.contractAddress as Address | null
  if (!factoryAddress) {
    throw new Error(`Deploy failed — no contractAddress in receipt. Status: ${receipt.status}`)
  }
  console.log(`  StealthDepositFactory: ${factoryAddress}`)
  console.log(`  gas used: ${receipt.gasUsed}`)

  // Sanity check: factory.computeAddress(canonical args) MUST equal
  // wallet's computeDepositAddress(canonical args). Same bytecode →
  // same CREATE2 prediction. If they diverge, the build is broken;
  // bail rather than write a bad address into the registry.
  console.log("\nVerifying wallet ↔ factory CREATE2 alignment...")
  const CANONICAL = {
    salt: "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
    recipientHash: "0x0000000000000000000000000000000000000000000000000000000000000002" as Hex,
    refundAddress: "0x0000000000000000000000000000000000000003" as Address,
    token: "0x0000000000000000000000000000000000000004" as Address,
    portal: "0x0000000000000000000000000000000000000005" as Address,
  }
  const factoryComputed = await publicClient.readContract({
    address: factoryAddress,
    abi: artifact.abi as never,
    functionName: "computeAddress",
    args: [
      CANONICAL.salt,
      CANONICAL.recipientHash,
      CANONICAL.refundAddress,
      CANONICAL.token,
      CANONICAL.portal,
    ],
  })
  const walletComputed = computeDepositAddress(
    factoryAddress,
    CANONICAL.salt,
    CANONICAL.recipientHash,
    CANONICAL.refundAddress,
    CANONICAL.token,
    CANONICAL.portal,
    loadStealthDepositBytecode(),
  )
  console.log(`  factory.computeAddress: ${factoryComputed}`)
  console.log(`  wallet computed:        ${walletComputed}`)
  if (String(factoryComputed).toLowerCase() !== walletComputed.toLowerCase()) {
    throw new Error(
      "CREATE2 alignment check FAILED — wallet bytecode and factory's " +
        "baked-in bytecode produce different addresses. The redeploy did " +
        "not fix the drift; do NOT update deployed-contracts.json with " +
        "this factory address until the source/build mismatch is resolved.",
    )
  }
  console.log("  ✓ wallet ↔ factory aligned")

  console.log("\nNext step — update the registry:")
  console.log(
    `  packages/backend/address-registry/deployed-contracts.json` +
      `  →  l1Addresses.testnet.factory = "${factoryAddress}"`,
  )
}

main().catch((err) => {
  console.error("ERROR:", err)
  process.exit(1)
})
