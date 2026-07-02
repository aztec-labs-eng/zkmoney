/**
 * Local Setup Script
 *
 * Deploys all L1/L2 contracts, starts the relayer HTTP server, and writes
 * a .env file with deployed addresses. Replicates the beforeAll from the
 * e2e bridge test as a standalone runnable script.
 *
 * Prerequisites: `aztec start --local-network` must be running.
 *
 * Usage: pnpm setup-local
 */

import dotenv from "dotenv"
import { createPublicClient, createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { rmSync, readdirSync } from "fs"
import { foundry } from "viem/chains"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import {
  deployBridgeContractsWithRealNitro,
  initializePortal,
  mintTestTokens,
} from "@obsidion/l1-bridge"
import { LocalTEESignerClient, registerTeeSigner } from "../src/tee/index.js"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createRelayerBackend } from "../src/createRelayerBackend.js"
import { RelayerState } from "../src/RelayerState.js"
import { createApp } from "../app.js"
import { deployTestToken } from "../../../sdk/test/utils/helper.js"
import type { ObsidionWalletTest } from "../../../sdk/src/obsidion/ObsidionWalletTest.js"
import { Network } from "@obsidion/sdk"
import { OidcKeyRegistryServer } from "../../email-registry/src/services/OidcKeyRegistryServer.js"
import {
  AZTEC_NODE_URL as CORE_AZTEC_NODE_URL,
  L1_CHAIN_ID as CORE_L1_CHAIN_ID,
  L1_RPC_URL as CORE_L1_RPC_URL,
  SERVICE_PORTS,
} from "@obsidion/core/constants"

// ── Constants ─────────────────────────────────────────────────────────────────

const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const

const L1_RPC_URL = CORE_L1_RPC_URL.LOCAL
const AZTEC_NODE_URL = CORE_AZTEC_NODE_URL
const L1_CHAIN_ID = BigInt(CORE_L1_CHAIN_ID.LOCAL)
const PORT = SERVICE_PORTS.bridgeRelayer

// User wallet address to mint test tokens to
const USER_ADDRESS = process.env.USER_ADDRESS as `0x${string}`
const MINT_AMOUNT = 1000n * 10n ** 6n // 1000 tokens for testing (6 decimals, USDC-like)

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

dotenv.config({ path: [join(__dirname, "../.env"), join(__dirname, "../../.env")] })

// ── Infrastructure checks ─────────────────────────────────────────────────────

async function checkAnvil(): Promise<boolean> {
  try {
    await createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) }).getChainId()
    return true
  } catch {
    return false
  }
}

async function checkAztec(): Promise<boolean> {
  try {
    await createAztecNodeClient(AZTEC_NODE_URL).getNodeInfo()
    return true
  } catch {
    return false
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log("=".repeat(60))
  console.log("Obsidion Local Setup")
  console.log("=".repeat(60))

  // ── Clean up stale PXE data ─────────────────────────────────────────────

  const relayerDir = join(__dirname, "..")
  const pxeDirs = readdirSync(relayerDir).filter((f) => f.startsWith("pxe-"))
  for (const dir of pxeDirs) {
    rmSync(join(relayerDir, dir), { recursive: true, force: true })
  }
  if (pxeDirs.length > 0) {
    console.log(`\nCleaned up ${pxeDirs.length} stale PXE directories`)
  }

  // ── Check infrastructure ──────────────────────────────────────────────────

  console.log("\nChecking infrastructure...")
  const [anvilOk, aztecOk] = await Promise.all([checkAnvil(), checkAztec()])

  if (!anvilOk) {
    console.error("Anvil is not running at " + L1_RPC_URL)
    console.error("Start with: aztec start --local-network")
    process.exit(1)
  }
  if (!aztecOk) {
    console.error("Aztec node is not running at " + AZTEC_NODE_URL)
    console.error("Start with: aztec start --local-network")
    process.exit(1)
  }
  console.log("  Anvil: OK")
  console.log("  Aztec: OK")

  // ── L1 clients ────────────────────────────────────────────────────────────

  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const relayerAccount = privateKeyToAccount(RELAYER_PRIVATE_KEY)
  const relayerL1Wallet = createWalletClient({
    account: relayerAccount,
    chain: foundry,
    transport: http(L1_RPC_URL),
  })

  const aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
  const nodeInfo = await aztecNode.getNodeInfo()
  const l1Addrs = nodeInfo.l1ContractAddresses

  // ── STEP 1: Deploy L1 contracts ─────────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 1: Deploy L1 contracts")
  console.log("=".repeat(60))

  // TEE signer: prefer TEE_SECP_SK from env (same key start-servers-sandbox.sh /
  // app.ts uses). Fall back to ephemeral for one-off runs without persistence.
  const draftBridgeContext = {
    l1Portal: TeeEthAddress.ZERO,
    l1ChainId: L1_CHAIN_ID,
    l2Bridge: AztecAddress.ZERO,
    rollupVersion: BigInt(nodeInfo.rollupVersion),
  }
  const teeSigner = process.env.TEE_SECP_SK?.trim()
    ? await LocalTEESignerClient.fromEnv(draftBridgeContext)
    : LocalTEESignerClient.ephemeral(draftBridgeContext)
  if (process.env.TEE_SECP_SK?.trim()) {
    console.log("  TEE signer: loaded from TEE_SECP_SK")
  } else {
    console.warn(
      "  TEE signer: ephemeral (random) — set TEE_SECP_SK in packages/backend/.env " +
        "if you restart the relayer via start-servers-sandbox.sh / app.ts",
    )
  }
  console.log(`  TEE eth address: ${teeSigner.ethAddress.toString()}`)
  console.log(
    `  TEE secp256k1 pubkey: (x=${teeSigner.publicKey.x
      .toString()
      .slice(0, 10)}..., y=${teeSigner.publicKey.y.toString().slice(0, 10)}...)`,
  )

  // L1 block time, not wall clock — the rollup setup warps L1 forward and
  // wall-clock fixtures would trip StaleTEEAttestation.
  const l1Block = await publicClient.getBlock()

  // Use `as any` to work around viem type strictness with EIP-7702 authorization
  const l1Deployment = await deployBridgeContractsWithRealNitro(
    relayerL1Wallet as any,
    publicClient as any,
    {
      registry: l1Addrs.registryAddress.toString() as `0x${string}`,
      rollup: l1Addrs.rollupAddress.toString() as `0x${string}`,
      inbox: l1Addrs.inboxAddress.toString() as `0x${string}`,
      outbox: l1Addrs.outboxAddress.toString() as `0x${string}`,
      rollupVersion: BigInt(nodeInfo.rollupVersion),
    },
    {
      pubKeyX: teeSigner.publicKey.x,
      pubKeyY: teeSigner.publicKey.y,
      ethAddress: teeSigner.ethAddress,
      encryptionPublicKey: teeSigner.encryptionPublicKey,
    },
    {
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1Chain: foundry,
      l1RpcUrl: L1_RPC_URL,
      l1ChainTimestampMillis: Number(l1Block.timestamp) * 1000,
    },
  )
  const portalAddress = l1Deployment.tokenPortal
  const l1TokenAddress = l1Deployment.testToken
  console.log(`  TokenPortal:  ${portalAddress}`)
  console.log(`  TestERC20:    ${l1TokenAddress}`)
  console.log(`  NitroValidator: ${l1Deployment.nitroValidatorAddress}`)

  // ── STEP 2: Create relayer backend ──────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 2: Create relayer backend")
  console.log("=".repeat(60))

  const relayer = await createRelayerBackend(
    {
      aztecNodeUrl: AZTEC_NODE_URL,
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      adminSecretKey: process.env.ADMIN_SECRET_KEY as string,
      l1RpcUrl: L1_RPC_URL,
      l1ChainId: L1_CHAIN_ID,
      l1Chain: foundry,
      portalAddress,
      tokenAddress: l1TokenAddress,
      dataDirectory: "pxe-relayer-local",
      teeSigner,
    },
    new RelayerState(),
  )
  const { adminAccount, bridgeService, sponsoredFeePaymentMethod } = relayer
  console.log("  Relayer backend created")

  // ── STEP 3: Deploy L2 bridge ────────────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 3: Deploy L2 bridge")
  console.log("=".repeat(60))

  const l2Bridge = await bridgeService.deployL2Bridge(
    {
      portalAddress,
      name: "USDC",
      symbol: "USDC",
      decimals: 6,
      minterAddress: adminAccount.getAddress(),
      adminAddress: adminAccount.getAddress(),
    },
    { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
  )
  const l2BridgeAddress = l2Bridge.address
  console.log(`  L2 Bridge: ${l2BridgeAddress.toString()}`)

  // Explicitly register bridge artifact on PXE for public function simulation
  const bridgeArtifact = await relayer.contractService.getArtifactForContract("assertedToken")
  const bridgeInstance = await aztecNode.getContract(l2BridgeAddress)
  if (bridgeInstance) {
    await relayer.backend.pxe.registerContract({
      instance: bridgeInstance,
      artifact: bridgeArtifact,
    })
    console.log("  Bridge artifact registered on PXE")
  }

  // ── STEP 4: Deploy L2 token (bridge as minter) ─────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 4: Deploy L2 token")
  console.log("=".repeat(60))

  const tokenDeploy = await deployTestToken(
    relayer.backend as unknown as ObsidionWalletTest,
    adminAccount.getAddress(),
    l2BridgeAddress,
    adminAccount.getAddress(),
    0n,
    undefined,
    "BridgeTestToken",
    "BTT",
    6n,
    { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
  )
  const l2TokenAddress = tokenDeploy.contract.address
  console.log(`  L2 Token: ${l2TokenAddress.toString()}`)

  // Explicitly register token artifact on PXE for cross-contract call simulation
  const tokenInstance = await aztecNode.getContract(l2TokenAddress)
  if (tokenInstance) {
    await relayer.backend.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenDeploy.artifact,
    })
    console.log("  Token artifact registered on PXE")
  }

  // Deploy the email registry contract. The admin-side deploy + AUD/JWK
  // management lives in OidcKeyRegistryServer (backend); the SDK's
  // OidcKeyRegistryService is query-only.
  const GOOGLE_OAUTH_CLIENT_ID =
    "608497417676-1jr8bn7tg7bjochd9glr9cmg1pj7ufq2.apps.googleusercontent.com"
  const emailRegistryServer = new OidcKeyRegistryServer(
    relayer.backend,
    adminAccount,
    String(CORE_L1_CHAIN_ID.LOCAL),
  )
  const emailRegistry = await emailRegistryServer.deployOidcKeyRegistryAndInitialize(
    GOOGLE_OAUTH_CLIENT_ID,
    {
      from: adminAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    },
  )
  const oidcKeyRegistryAddress = emailRegistry.address
  console.log(`  Email Registry: ${oidcKeyRegistryAddress.toString()}`)

  // ── STEP 5: Set token + initialize L1 portal ───────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 5: Set token + initialize L1 portal")
  console.log("=".repeat(60))

  await initializePortal(
    relayerL1Wallet as any,
    publicClient as any,
    portalAddress,
    l2BridgeAddress,
  )
  console.log("  Portal initialized")

  // Reify the signer with the deployed (portal, l2Bridge) tuple, then run the
  // L1 registerTee → L2 consume_signer_registration sequence. Without this, the bridge's `validate_note` predicates
  // fail and `balance_of_private` silently returns 0 for every claim.
  const reifiedSigner = teeSigner.withBridgeContext({
    l1Portal: TeeEthAddress.fromString(portalAddress),
    l1ChainId: L1_CHAIN_ID,
    l2Bridge: l2BridgeAddress,
    rollupVersion: BigInt(nodeInfo.rollupVersion),
  })
  await bridgeService.setTeeSigner(reifiedSigner)

  console.log("\n" + "=".repeat(60))
  console.log("STEP 5b: Register TEE signer on L1 + L2")
  console.log("=".repeat(60))
  const extendedL1Client = createExtendedL1Client([L1_RPC_URL], RELAYER_PRIVATE_KEY, foundry)
  await registerTeeSigner({
    signer: reifiedSigner,
    portal: l1Deployment.portal,
    fixture: l1Deployment.fixture,
    nitroValidatorAddress: l1Deployment.nitroValidatorAddress,
    l2BridgeAddress,
    bridgeArtifact,
    wallet: relayer.backend,
    relayerAccount: adminAccount,
    l1Client: extendedL1Client,
    network: Network.SANDBOX,
    feePaymentMethod: sponsoredFeePaymentMethod,
  })
  console.log("  TEE signer registered (L1 + L2)")

  // ── STEP 6: Mint test tokens to user wallet ─────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 6: Mint test tokens to user wallet")
  console.log("=".repeat(60))

  // Send ETH for gas
  const ethAmount = 10n * 10n ** 18n // 10 ETH
  const ethTxHash = await relayerL1Wallet.sendTransaction({
    to: USER_ADDRESS,
    value: ethAmount,
    chain: foundry,
  })
  await publicClient.waitForTransactionReceipt({ hash: ethTxHash })
  console.log(`  Sent ${ethAmount / 10n ** 18n} ETH to ${USER_ADDRESS}`)

  // Mint ERC20 test tokens
  await mintTestTokens(
    relayerL1Wallet as any,
    publicClient as any,
    l1TokenAddress,
    USER_ADDRESS,
    MINT_AMOUNT,
  )
  console.log(`  Minted ${MINT_AMOUNT / 10n ** 6n} tokens to ${USER_ADDRESS}`)

  // ── STEP 7: Start relayer HTTP server ───────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 7: Start relayer HTTP server")
  console.log("=".repeat(60))

  const app = createApp(bridgeService, relayer.store)
  app.listen(PORT, () => {
    console.log(`\n  Relayer listening on http://localhost:${PORT}`)
    console.log("\n" + "=".repeat(60))
    console.log("SETUP COMPLETE")
    console.log("=".repeat(60))
    console.log("\nEndpoints:")
    console.log(`  GET  http://localhost:${PORT}/health`)
    console.log(`  POST http://localhost:${PORT}/setup`)
    console.log(`  GET  http://localhost:${PORT}/balance/:eoaAddress`)
    console.log(`  POST http://localhost:${PORT}/sweep`)
    console.log(`  GET  http://localhost:${PORT}/sweep/:jobId`)
    console.log(`  POST http://localhost:${PORT}/twitter/request_token`)
    console.log(`  POST http://localhost:${PORT}/twitter/access_token`)
    console.log(`  POST http://localhost:${PORT}/twitter/callback`)
    console.log("\nPress Ctrl+C to stop\n")
  })
}

main().catch((err) => {
  console.error("Setup failed:", err)
  process.exit(1)
})
