#!/usr/bin/env tsx
/**
 * Fork-Based ENS Setup Script
 *
 * Forks mainnet via anvil so the real ENS registry (chain ID 1) is available.
 * Impersonates the zk.money name owner and points the resolver at our
 * ObsidionStealthResolver. MetaMask will resolve ENS names natively since
 * the chain ID is 1.
 *
 * Usage:
 *   1. Start anvil forking mainnet:
 *        anvil --fork-url https://eth-mainnet.g.alchemy.com/v2/YOUR_KEY --chain-id 1
 *   2. Build contracts: `cd packages/l1-bridge && forge build`
 *   3. Run: `pnpm local:ens:fork`
 *
 * Environment variables (all optional):
 *   L1_RPC_URL          — anvil RPC URL (default: http://localhost:8545)
 *   GATEWAY_PORT        — gateway server port (default: 5030)
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  namehash,
  labelhash,
  type Address,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { mainnet } from "viem/chains"
import { existsSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import type { Server } from "http"

// Local utilities — only the ABI and canonical address (no deploy/hierarchy helpers)
import { ENSRegistryAbi, CANONICAL_ENS_ADDRESS } from "./ens-utils.js"

// L1 bridge imports
import {
  deployBridgeContracts,
  loadArtifact,
  deriveStealthKeys,
  extractViewingKeyNode,
} from "../../../../l1-bridge/src/index.js"

// ENS gateway imports
import { createApp } from "../../app.js"
import type { GatewayConfig } from "../../src/utils/config.js"
import { signRegistration } from "../../src/utils/register.js"
import StealthAddressStore from "../../src/stores/StealthAddressStore.js"
import assert from "assert"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

function findRepoRoot(startDir: string): string {
  let currentDir = startDir
  while (true) {
    if (existsSync(join(currentDir, "pnpm-workspace.yaml"))) {
      return currentDir
    }
    const parentDir = dirname(currentDir)
    if (parentDir === currentDir) {
      throw new Error("Could not locate repo root (pnpm-workspace.yaml not found)")
    }
    currentDir = parentDir
  }
}

/**
 * Convert a bigint to a 32-byte big-endian Uint8Array
 */
function bigIntToBytes32(value: bigint): Uint8Array {
  return bigIntToBytes(value, 32)
}

/**
 * Convert a bigint to a byte array (big-endian)
 */
function bigIntToBytes(value: bigint, length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  let remaining = value
  for (let i = length - 1; i >= 0; i--) {
    bytes[i] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return bytes
}

// ── Anvil well-known accounts ────────────────────────────────────────────────

/** Anvil account #0 — deployer */
const DEPLOYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const

/** Anvil account #2 — CCIP-Read gateway signer */
const GATEWAY_SIGNER_PRIVATE_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const

// ── Configuration ────────────────────────────────────────────────────────────

const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545"
const L1_CHAIN_ID = 1n
const GATEWAY_PORT = parseInt(process.env.GATEWAY_PORT ?? "5030", 10)

// Deterministic Alice secret — fixed for reproducible local testing
const ALICE_SECRET = BigInt("0x" + "ab".repeat(32))
// Dummy L2 address — just needs to be a valid 32-byte field element
const ALICE_L2_ADDRESS = ("0x" + "01".repeat(32)) as `0x${string}`

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address

// ── Helpers ──────────────────────────────────────────────────────────────────

function header(title: string) {
  console.log("\n" + "=".repeat(60))
  console.log(`  ${title}`)
  console.log("=".repeat(60))
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log("\n" + "=".repeat(60))
  console.log("  Fork-Based ENS Setup for MetaMask Testing")
  console.log("=".repeat(60))

  // ── Phase 0: Prerequisites ──────────────────────────────────────────────────

  header("Phase 0: Prerequisites Check")

  const publicClient = createPublicClient({
    chain: mainnet,
    transport: http(L1_RPC_URL),
  })

  try {
    const chainId = await publicClient.getChainId()
    if (chainId !== 1) {
      console.error(`\n  ERROR: Chain ID is ${chainId}, expected 1`)
      console.error("  Start anvil with: anvil --fork-url <MAINNET_RPC> --chain-id 1\n")
      process.exit(1)
    }
    console.log(`  Anvil running at ${L1_RPC_URL} (chain ID: ${chainId})`)
  } catch {
    console.error(`\n  ERROR: Anvil not running at ${L1_RPC_URL}`)
    console.error("  Start it with: anvil --fork-url <MAINNET_RPC> --chain-id 1\n")
    process.exit(1)
  }

  // Check forge artifacts exist
  const repoRoot = findRepoRoot(__dirname)
  const artifactsDir = join(repoRoot, "packages", "l1-bridge", "out")
  const resolverArtifactPath = join(
    artifactsDir,
    "ObsidionStealthResolver.sol",
    "ObsidionStealthResolver.json",
  )
  if (!existsSync(resolverArtifactPath)) {
    console.error(`\n  ERROR: ObsidionStealthResolver artifact not found at:`)
    console.error(`  ${resolverArtifactPath}`)
    console.error("  Build contracts first: cd packages/l1-bridge && forge build\n")
    process.exit(1)
  }
  console.log("  Forge artifacts found")

  // Create deployer wallet client
  const deployerAccount = privateKeyToAccount(DEPLOYER_PRIVATE_KEY)
  const deployerWallet = createWalletClient({
    account: deployerAccount,
    chain: mainnet,
    transport: http(L1_RPC_URL),
  })

  // Clear stealth store from previous runs
  StealthAddressStore.clearAll()

  // ── Phase 1: Discover ENS Name Ownership ──────────────────────────────────

  header("Phase 1: Discover ENS Name Ownership")

  const zkMoneyNode = namehash("zk.money")
  const moneyNode = namehash("money")

  let nameOwner: Address

  // Check who owns zk.money
  const zkMoneyOwner = (await publicClient.readContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "owner",
    args: [zkMoneyNode],
  })) as Address

  if (zkMoneyOwner !== ZERO_ADDRESS) {
    // zk.money has an owner — impersonate them directly
    nameOwner = zkMoneyOwner
    console.log(`  zk.money owner: ${nameOwner}`)
  } else {
    // zk.money not registered — check .money TLD
    const moneyOwner = (await publicClient.readContract({
      address: CANONICAL_ENS_ADDRESS,
      abi: ENSRegistryAbi,
      functionName: "owner",
      args: [moneyNode],
    })) as Address

    if (moneyOwner === ZERO_ADDRESS) {
      throw new Error(
        "Neither zk.money nor .money have an owner on the fork. " +
          "The fork may not have the ENS registry at the expected state.",
      )
    }

    console.log(`  zk.money has no owner, .money owner: ${moneyOwner}`)
    console.log("  Creating zk.money subnode via .money owner...")

    // Impersonate .money owner to create zk.money
    await publicClient.transport.request({
      method: "anvil_impersonateAccount" as any,
      params: [moneyOwner],
    })
    await publicClient.transport.request({
      method: "anvil_setBalance" as any,
      params: [moneyOwner, "0x56BC75E2D63100000"], // 100 ETH
    })

    const moneyWallet = createWalletClient({
      account: moneyOwner,
      chain: mainnet,
      transport: http(L1_RPC_URL),
    })

    const zkLabel = labelhash("zk")
    const setSubnodeHash = await moneyWallet.writeContract({
      address: CANONICAL_ENS_ADDRESS,
      abi: ENSRegistryAbi,
      functionName: "setSubnodeOwner",
      args: [moneyNode, zkLabel, deployerAccount.address],
    })
    await publicClient.waitForTransactionReceipt({ hash: setSubnodeHash })

    await publicClient.transport.request({
      method: "anvil_stopImpersonatingAccount" as any,
      params: [moneyOwner],
    })

    nameOwner = deployerAccount.address
    console.log(`  Created zk.money owned by deployer: ${nameOwner}`)
  }

  // Impersonate the name owner and fund them
  await publicClient.transport.request({
    method: "anvil_impersonateAccount" as any,
    params: [nameOwner],
  })
  await publicClient.transport.request({
    method: "anvil_setBalance" as any,
    params: [nameOwner, "0x56BC75E2D63100000"], // 100 ETH
  })

  console.log(`  Impersonating ${nameOwner} for resolver setup`)

  // ── Phase 2: Deploy L1 Contracts ──────────────────────────────────────────

  header("Phase 2: Deploy L1 Contracts")

  const dummyRegistryAddress = "0x0000000000000000000000000000000000000001" as Address
  const l1Deployment = await deployBridgeContracts(
    deployerWallet as unknown as Parameters<typeof deployBridgeContracts>[0],
    publicClient as unknown as Parameters<typeof deployBridgeContracts>[1],
    dummyRegistryAddress,
  )

  const tokenAddress = l1Deployment.testToken
  const portalAddress = l1Deployment.tokenPortal
  const factoryAddress = l1Deployment.stealthDepositFactory!

  console.log(`  MockERC20:             ${tokenAddress}`)
  console.log(`  ObsidionTokenPortal:   ${portalAddress} (not initialized — resolver-only)`)
  console.log(`  StealthDepositFactory: ${factoryAddress}`)

  // ── Phase 3: Deploy ObsidionStealthResolver ───────────────────────────────

  header("Phase 3: Deploy ObsidionStealthResolver")

  const signerAccount = privateKeyToAccount(GATEWAY_SIGNER_PRIVATE_KEY)
  const gatewayUrl = `http://localhost:${GATEWAY_PORT}/{sender}/{data}`

  const resolverArtifact = loadArtifact("ObsidionStealthResolver")
  const resolverHash = await deployerWallet.deployContract({
    abi: resolverArtifact.abi,
    bytecode: resolverArtifact.bytecode,
    args: [signerAccount.address, [gatewayUrl], 300n],
  })
  const resolverReceipt = await publicClient.waitForTransactionReceipt({ hash: resolverHash })
  const resolverAddress = resolverReceipt.contractAddress!

  console.log(`  Resolver:  ${resolverAddress}`)
  console.log(`  Signer:    ${signerAccount.address}`)
  console.log(`  Gateway:   ${gatewayUrl}`)

  // ── Phase 4: Set Resolver on zk.money ─────────────────────────────────────

  header("Phase 4: Set Resolver on zk.money")

  const nameOwnerWallet = createWalletClient({
    account: nameOwner,
    chain: mainnet,
    transport: http(L1_RPC_URL),
  })

  const setResolverHash = await nameOwnerWallet.writeContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "setResolver",
    args: [zkMoneyNode, resolverAddress],
  })
  await publicClient.waitForTransactionReceipt({ hash: setResolverHash })

  // Verify
  const resolverResult = await publicClient.readContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "resolver",
    args: [zkMoneyNode],
  })
  console.log(`  zk.money resolver set to: ${resolverResult}`)

  // Stop impersonation
  await publicClient.transport.request({
    method: "anvil_stopImpersonatingAccount" as any,
    params: [nameOwner],
  })
  console.log(`  Stopped impersonating ${nameOwner}`)

  // ── Phase 5: Start ENS Gateway ────────────────────────────────────────────

  header("Phase 5: Start ENS Gateway")

  const gatewayConfig: GatewayConfig = {
    signerPrivateKey: GATEWAY_SIGNER_PRIVATE_KEY,
    l1RpcUrl: L1_RPC_URL,
    l1ChainId: L1_CHAIN_ID,
    rollupId: "420", // TODO: this isnt right
    factoryAddress,
    portalAddress,
    tokenAddress,
    relayerUrl: "http://localhost:0", // no relayer in resolver-only mode
    port: GATEWAY_PORT,
    responseTtl: 300,
    sweepPollInterval: 999_999_999, // disabled — no relayer
    resolverAddress,
    APP_ATTEST_ENABLED: false,
    IS_TEST_MODE: false,
    TAG_RESOLVER_ONLY: false,
  }

  const { app, signingService, shutdown } = createApp(gatewayConfig)

  assert(signingService, "Signing service is required")

  const gatewayServer: Server = await new Promise((resolve) => {
    const server = app.listen(GATEWAY_PORT, () => {
      console.log(`  Gateway listening at http://localhost:${GATEWAY_PORT}`)
      console.log(`  Signer address: ${signingService.signerAddress}`)
      resolve(server)
    })
  })

  // ── Phase 6: Register Test User ───────────────────────────────────────────

  header("Phase 6: Register Test User (alice)")

  const aliceKeys = deriveStealthKeys(ALICE_SECRET)
  const viewingKeyNode = extractViewingKeyNode(aliceKeys.viewingPrivateKey)
  const aliceViewingKeyNodeXpriv = viewingKeyNode.privateExtendedKey

  // Sign the registration
  const registrationSignature = signRegistration(
    "alice",
    aliceKeys.spendingPublicKey,
    ALICE_L2_ADDRESS,
    aliceViewingKeyNodeXpriv,
    bigIntToBytes32(aliceKeys.spendingPrivateKey),
  )

  // POST to the gateway's /register endpoint
  const registerRes = await fetch(`http://localhost:${GATEWAY_PORT}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "alice",
      spendingPublicKey: aliceKeys.spendingPublicKey,
      l2Address: ALICE_L2_ADDRESS,
      viewingKeyNodeXpriv: aliceViewingKeyNodeXpriv,
      signature: registrationSignature,
      taggingPublicKey: "0x" + "00".repeat(32), // dummy — local testing only
      rollupId: gatewayConfig.rollupId,
    }),
  })

  if (!registerRes.ok) {
    const errorText = await registerRes.text()
    throw new Error(`Registration failed (${registerRes.status}): ${errorText}`)
  }

  const regData = await registerRes.json()
  console.log(`  Registered: alice.zk.money`)
  console.log(`  Spending public key: ${aliceKeys.spendingPublicKey}`)

  // ── Phase 7: Output Configuration & Stay Running ──────────────────────────

  console.log("\n")
  console.log("============================================")
  console.log("  Fork-Based ENS Infrastructure Ready")
  console.log("============================================")
  console.log("")
  console.log("MetaMask Setup:")
  console.log("  Add as custom network with:")
  console.log(`    RPC URL:   ${L1_RPC_URL}`)
  console.log(`    Chain ID:  1`)
  console.log("  Then type alice.zk.money in the address bar")
  console.log("")
  console.log(`ENS Registry:  ${CANONICAL_ENS_ADDRESS} (from mainnet fork)`)
  console.log(`Resolver:      ${resolverAddress}`)
  console.log(`Signer:        ${signerAccount.address}`)
  console.log("")
  console.log("L1 Contracts:")
  console.log(`  MockERC20:             ${tokenAddress}`)
  console.log(`  StealthDepositFactory: ${factoryAddress}`)
  console.log(`  ObsidionTokenPortal:   ${portalAddress}`)
  console.log("")
  console.log(`ENS Gateway:   http://localhost:${GATEWAY_PORT}`)
  console.log("")
  console.log(`Registered:    alice.zk.money`)
  console.log("")
  console.log("Test with:")
  console.log(`  curl http://localhost:${GATEWAY_PORT}/health`)
  console.log(`  pnpm tsx scripts/local-ens-setup/test-resolve.ts`)
  console.log("")
  console.log("Press Ctrl+C to stop.")
  console.log("")

  // Keep the process alive
  process.on("SIGINT", async () => {
    console.log("\n\nShutting down...")
    await shutdown()
    gatewayServer.close()
    console.log("Done.")
    process.exit(0)
  })

  process.on("SIGTERM", async () => {
    await shutdown()
    gatewayServer.close()
    process.exit(0)
  })
}

main().catch((error) => {
  console.error("\nFailed to set up fork-based ENS:", error)
  process.exit(1)
})
