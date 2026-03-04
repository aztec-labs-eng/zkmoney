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

import { createPublicClient, createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { rmSync, readdirSync } from "fs"
import { foundry } from "viem/chains"
import { writeFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { deployBridgeContracts, initializePortal, mintTestTokens } from "@obsidion/l1-bridge"
import { createRelayerBackend } from "../src/createRelayerBackend.js"
import { createApp } from "../app.js"
import { deployTestToken } from "../../../aztec-contracts/test/utils/helper.js"
import type { ObsidionWalletTest } from "../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { EmailRegistryService } from "@obsidion/sdk"
import { Fr } from "@aztec/foundation/curves/bn254"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"

// ── Constants ─────────────────────────────────────────────────────────────────

const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const

const L1_RPC_URL = "http://localhost:8545"
const AZTEC_NODE_URL = "http://localhost:8080"
const L1_CHAIN_ID = 31337n
const PORT = 3457

// User wallet address to mint test tokens to
const USER_ADDRESS = "0x2A3Ce312571612d2ca3A05F4AB5f6AbEde266271" as const
const MINT_AMOUNT = 1000n * 10n ** 18n // 1000 tokens for testing

const TWITTER_CONSUMER_KEY = process.env.TWITTER_CONSUMER_KEY ?? ""
const TWITTER_CONSUMER_SECRET = process.env.TWITTER_CONSUMER_SECRET ?? ""
const PRIMUS_APP_ID = process.env.PRIMUS_APP_ID ?? ""
const PRIMUS_APP_SECRET = process.env.PRIMUS_APP_SECRET ?? ""

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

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
  const registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`

  // ── STEP 1: Deploy L1 contracts ─────────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 1: Deploy L1 contracts")
  console.log("=".repeat(60))

  // Use `as any` to work around viem type strictness with EIP-7702 authorization
  const l1Deployment = await deployBridgeContracts(
    relayerL1Wallet as any,
    publicClient as any,
    registryAddress,
  )
  const policyAddress = l1Deployment.bridgePolicy
  const portalAddress = l1Deployment.tokenPortal
  const l1TokenAddress = l1Deployment.testToken
  console.log(`  BridgePolicy: ${policyAddress}`)
  console.log(`  TokenPortal:  ${portalAddress}`)
  console.log(`  TestERC20:    ${l1TokenAddress}`)

  // ── STEP 2: Create relayer backend ──────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 2: Create relayer backend")
  console.log("=".repeat(60))

  const relayer = await createRelayerBackend({
    aztecNodeUrl: AZTEC_NODE_URL,
    relayerPrivateKey: RELAYER_PRIVATE_KEY,
    l1RpcUrl: L1_RPC_URL,
    l1ChainId: L1_CHAIN_ID,
    l1Chain: foundry,
    policyAddress,
    portalAddress,
    tokenAddress: l1TokenAddress,
    dataDirectory: "pxe-relayer-local",
  })
  const { adminAccount, bridgeService, sponsoredFeePaymentMethod } = relayer
  console.log("  Relayer backend created")

  // ── STEP 3: Deploy L2 bridge ────────────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 3: Deploy L2 bridge")
  console.log("=".repeat(60))

  const l2Bridge = await bridgeService.deployL2Bridge(
    { tokenAddress: AztecAddress.ZERO, portalAddress },
    { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
  )
  const l2BridgeAddress = l2Bridge.address
  console.log(`  L2 Bridge: ${l2BridgeAddress.toString()}`)

  // Explicitly register bridge artifact on PXE for public function simulation
  const bridgeArtifact = await relayer.contractService.getArtifactForContract("obsidionTokenBridge")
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
    18n,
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

  // // publish a single key account contract
  // const secret = Fr.random()
  // const salt = Fr.random()
  // const sk = deriveMasterIncomingViewingSecretKey(secret)
  // const accountContract = new SchnorrAccountContract(GrumpkinScalar.fromBuffer(sk.toBuffer()))
  // const accountManager = await AccountManager.create(
  //   relayer.backend as unknown as ObsidionWalletTest,
  //   secret,
  //   accountContract,
  //   salt,
  // )
  // const instance = accountManager.getInstance()
  // const artifact = await accountManager.getAccountContract().getContractArtifact()
  // await relayer.backend.registerContract(instance, artifact, accountManager.getSecretKey())

  // const account = await accountManager.getAccount()
  // await relayer.backend.setAccounts([account])
  // const accountAddress = account.getAddress()

  // // lol, need to not do this
  // const deploy = await accountManager.getDeployMethod()
  // const tx = await deploy.send({
  //   from: AztecAddress.ZERO,
  //   fee: { paymentMethod: sponsoredFeePaymentMethod },
  // })
  // console.log("deploy tx", tx)

  // Deploy the email registry contract
  const emailRegistryService = new EmailRegistryService(
    relayer.backend as unknown as import("@obsidion/sdk").ObsidionWallet,
    adminAccount,
    "http://localhost:5010/email",
    ["608497417676-1jr8bn7tg7bjochd9glr9cmg1pj7ufq2.apps.googleusercontent.com"],
    "31337",
  )
  const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize({
    sendOptions: {
      from: adminAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    },
  })
  const emailRegistryAddress = emailRegistry.address
  console.log(`  Email Registry: ${emailRegistryAddress.toString()}`)

  // ── STEP 5: Set token + initialize L1 portal ───────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 5: Set token + initialize L1 portal")
  console.log("=".repeat(60))

  await bridgeService.setToken(l2TokenAddress, {
    from: adminAccount.getAddress(),
    fee: { paymentMethod: sponsoredFeePaymentMethod },
  })
  await initializePortal(
    relayerL1Wallet as any,
    publicClient as any,
    portalAddress,
    registryAddress,
    l1TokenAddress,
    l2BridgeAddress.toString() as `0x${string}`,
  )
  bridgeService.getBridgeManager().setL2BridgeAddress(l2BridgeAddress.toString() as `0x${string}`)
  console.log("  Portal initialized")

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
  console.log(`  Minted ${MINT_AMOUNT / 10n ** 18n} tokens to ${USER_ADDRESS}`)

  // ── STEP 7: Write .env ──────────────────────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 7: Write .env")
  console.log("=".repeat(60))

  const envContent = [
    `RELAYER_PRIVATE_KEY=${RELAYER_PRIVATE_KEY}`,
    `PORTAL_ADDRESS=${portalAddress}`,
    `L1_TOKEN_ADDRESS=${l1TokenAddress}`,
    `POLICY_ADDRESS=${policyAddress}`,
    `L2_BRIDGE_ADDRESS=${l2BridgeAddress.toString()}`,
    `L2_TOKEN_ADDRESS=${l2TokenAddress.toString()}`,
    `L1_RPC_URL=${L1_RPC_URL}`,
    `AZTEC_NODE_URL=${AZTEC_NODE_URL}`,
    `L1_CHAIN_ID=${L1_CHAIN_ID}`,
    `EMAIL_REGISTRY_ADDRESS=${emailRegistryAddress.toString()}`,
    `RELAYER_ACCOUNT_ADDRESS=${adminAccount.getAddress().toString()}`,
    `IS_SANDBOX=true`,
    `TWITTER_CONSUMER_KEY=${TWITTER_CONSUMER_KEY}`,
    `TWITTER_CONSUMER_SECRET=${TWITTER_CONSUMER_SECRET}`,
    `PRIMUS_APP_ID=${PRIMUS_APP_ID}`,
    `PRIMUS_APP_SECRET=${PRIMUS_APP_SECRET}`,
  ].join("\n")

  const envPath = join(__dirname, "..", ".env")
  writeFileSync(envPath, envContent + "\n")
  console.log(`  Written to ${envPath}`)
  console.log(envContent)

  // Also write webapp .env
  const webappEnvContent = [
    `VITE_RELAYER_URL=http://localhost:${PORT}`,
    `VITE_POLICY_ADDRESS=${policyAddress}`,
    `VITE_PORTAL_ADDRESS=${portalAddress}`,
    `VITE_L1_TOKEN_ADDRESS=${l1TokenAddress}`,
    `VITE_L1_CHAIN_ID=${L1_CHAIN_ID}`,
    `VITE_L2_BRIDGE_ADDRESS=${l2BridgeAddress.toString()}`,
    `VITE_RELAYER_ACCOUNT_ADDRESS=${adminAccount.getAddress().toString()}`,
    `VITE_L2_TOKEN_ADDRESS=${l2TokenAddress.toString()}`,
    `VITE_EMAIL_REGISTRY_ADDRESS=${emailRegistryAddress.toString()}`,
    `VITE_GOOGLE_CLIENT_ID=608497417676-1jr8bn7tg7bjochd9glr9cmg1pj7ufq2.apps.googleusercontent.com`,
    `VITE_TWITTER_CONSUMER_KEY=${TWITTER_CONSUMER_KEY}`,
    `VITE_TWITTER_CONSUMER_SECRET=${TWITTER_CONSUMER_SECRET}`,
    `VITE_PRIMUS_APP_ID=${PRIMUS_APP_ID}`,
    `VITE_PRIMUS_APP_SECRET=${PRIMUS_APP_SECRET}`,
  ].join("\n")

  const webappEnvPath = join(__dirname, "..", "..", "..", "paylink-web", ".env")
  writeFileSync(webappEnvPath, webappEnvContent + "\n")
  console.log(`\n  Webapp .env written to ${webappEnvPath}`)

  // ── STEP 8: Start relayer HTTP server ───────────────────────────────────

  console.log("\n" + "=".repeat(60))
  console.log("STEP 8: Start relayer HTTP server")
  console.log("=".repeat(60))

  const app = createApp(bridgeService)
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
