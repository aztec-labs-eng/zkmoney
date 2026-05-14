/**
 * L1 Contract Deployment utilities
 *
 * Deploys the oxide TEEPortal, StealthDepositFactory, MockPredicate, and a
 * MockERC20 underlying token for sandbox / testnet bridge bringup.
 *
 * TEE attestation (registerTee + signed withdrawals) is Phase 4 of
 * oxide-integration.md — until that lands, the portal can accept deposits
 * (MockPredicate gates them open) but `withdraw` will revert with
 * `UnregisteredTEE`. Deploys here pass `address(0)` for the Nitro cert
 * manager / validator and a permissive Caps tuple.
 */
import { type PublicClient, type WalletClient, type Address, getContract, Hex } from "viem"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { AztecAddress } from "@aztec/aztec.js/addresses"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/** MockERC20 decimals — mirrors USDC (6 decimals) */
export const MOCK_TOKEN_DECIMALS = 6

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000"
// Caps values mirroring oxide's `TEEPortalBase.t.sol`: refill 1e18 per second
// up to a 500_000e18 ceiling, with a per-tx cap of 2500e18. Easily covers
// USDC-decimal test deposits without triggering Caps math.
const ONE_ETH = 10n ** 18n
const CAPS_RATE = ONE_ETH
const CAPS_GLOBAL_LIMIT = 500_000n * ONE_ETH
const CAPS_TX_LIMIT = 2_500n * ONE_ETH

/**
 * Load compiled contract artifact from Foundry output. `solFile` lets the
 * caller point at a different `.sol` than the contract name (the Forge
 * out/ layout is keyed by source file, not contract).
 */
function loadArtifact(contractName: string, solFile: string = contractName): {
  abi: any
  bytecode: Hex
} {
  const artifactPath = join(__dirname, "..", "out", `${solFile}.sol`, `${contractName}.json`)
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
  }
}

/**
 * Deploy a contract using Foundry-compiled bytecode
 */
async function deployContract(
  walletClient: WalletClient,
  publicClient: PublicClient,
  name: string,
  constructorArgs: any[] = [],
  solFile?: string,
): Promise<Address> {
  const { abi, bytecode } = loadArtifact(name, solFile ?? name)
  const account = walletClient.account!
  const chain = walletClient.chain!

  const hash = await walletClient.deployContract({
    account,
    chain,
    abi,
    bytecode,
    args: constructorArgs,
  })

  const receipt = await publicClient.waitForTransactionReceipt({ hash })

  if (!receipt.contractAddress) {
    throw new Error(`Failed to deploy ${name}`)
  }

  return receipt.contractAddress
}

/**
 * Deployment result with all contract addresses
 */
export interface DeploymentResult {
  tokenPortal: Address
  testToken: Address
  registryAddress: Address
  mockPredicate: Address
  stealthDepositFactory?: Address
}

/**
 * Aztec L1 wiring that `TEEPortal`'s constructor needs. Sourced from
 * `node.getNodeInfo().l1ContractAddresses`.
 */
export interface AztecL1Wiring {
  registry: Address
  rollup: Address
  inbox: Address
  outbox: Address
  rollupVersion: bigint
}

/**
 * Deploy all L1 bridge contracts for testing.
 *
 * Note: the portal is deployed but NOT initialized. Call `initializePortal`
 * after deploying the L2 bridge to bind it. The `forcedExitVerifier` slot
 * is set to `address(0)` — forced exits are out of scope until Phase 6.
 */
export async function deployBridgeContracts(
  walletClient: WalletClient,
  publicClient: PublicClient,
  aztec: AztecL1Wiring,
): Promise<DeploymentResult> {
  const account = walletClient.account!
  const owner = account.address
  console.log(`Deploying contracts from ${owner}...`)

  // 1. MockERC20 underlying token (test-only).
  console.log("Deploying MockERC20...")
  const mockERC20Artifact = loadMockERC20Artifact()
  const tokenHash = await walletClient.deployContract({
    account,
    chain: walletClient.chain!,
    abi: mockERC20Artifact.abi,
    bytecode: mockERC20Artifact.bytecode,
    args: [],
  })
  const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash })
  const testToken = tokenReceipt.contractAddress!
  console.log(`  MockERC20 deployed at: ${testToken}`)

  // 2. MockPredicate — accepts every caller. Replace with a real
  // `IPredicate` implementation in Phase 5 of oxide-integration.md.
  console.log("Deploying MockPredicate...")
  const mockPredicate = await deployContract(walletClient, publicClient, "MockPredicate", [true])
  console.log(`  MockPredicate deployed at: ${mockPredicate}`)

  // 3. TEEPortal — vendored from oxide. Constructor wiring:
  //   (owner, certManager, nitroValidator, predicate, underlying, AztecWiring,
  //    rate, globalLimit, txLimit)
  // We pass address(0) for certManager/nitroValidator/forcedExitVerifier
  // because the deploy skips TEE registration and forced exits. Caps use
  // uint128 max — effectively permissive while staying inside Caps's
  // arithmetic headroom (see UINT128_MAX comment above).
  console.log("Deploying TEEPortal...")
  const aztecStruct = {
    inbox: aztec.inbox,
    outbox: aztec.outbox,
    rollup: aztec.rollup,
    registry: aztec.registry,
    forcedExitVerifier: ZERO_ADDRESS,
    rollupVersion: aztec.rollupVersion,
  }
  const tokenPortal = await deployContract(walletClient, publicClient, "TEEPortal", [
    owner,
    ZERO_ADDRESS, // _certManager
    ZERO_ADDRESS, // _nitroValidator
    mockPredicate,
    testToken,
    aztecStruct,
    CAPS_RATE,
    CAPS_GLOBAL_LIMIT,
    CAPS_TX_LIMIT,
  ])
  console.log(`  TEEPortal deployed at: ${tokenPortal}`)

  // 4. StealthDepositFactory — obsidion-side CREATE2 factory.
  console.log("Deploying StealthDepositFactory...")
  const stealthDepositFactory = await deployContract(
    walletClient,
    publicClient,
    "StealthDepositFactory",
    [],
  )
  console.log(`  StealthDepositFactory deployed at: ${stealthDepositFactory}`)

  return {
    tokenPortal,
    testToken,
    registryAddress: aztec.registry,
    mockPredicate,
    stealthDepositFactory,
  }
}

/**
 * Bind the deployed TEEPortal to its L2 counterpart. One-shot, owner-only.
 */
export async function initializePortal(
  walletClient: WalletClient,
  publicClient: PublicClient,
  portalAddress: Address,
  l2BridgeAddress: AztecAddress,
): Promise<void> {
  const account = walletClient.account!
  const portalArtifact = loadArtifact("TEEPortal")

  const portal = getContract({
    address: portalAddress,
    abi: portalArtifact.abi,
    client: { public: publicClient, wallet: walletClient },
  })

  console.log("Initializing TEEPortal...")
  console.log(`  L2 Bridge: ${l2BridgeAddress}`)

  const initHash = await portal.write.initialize([l2BridgeAddress.toString()], {
    account,
    chain: walletClient.chain!,
  })
  await publicClient.waitForTransactionReceipt({ hash: initHash })
  console.log(`  Portal initialized`)
}

/**
 * Load MockERC20 artifact from test contract output
 */
function loadMockERC20Artifact(): { abi: any; bytecode: Hex } {
  const artifactPath = join(__dirname, "..", "out", "StealthDeposit.t.sol", "MockERC20.json")
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
  }
}

/**
 * Mint test tokens to an address
 */
export async function mintTestTokens(
  walletClient: WalletClient,
  publicClient: PublicClient,
  tokenAddress: Address,
  recipient: Address,
  amount: bigint,
): Promise<void> {
  const mockERC20Artifact = loadMockERC20Artifact()
  const token = getContract({
    address: tokenAddress,
    abi: mockERC20Artifact.abi,
    client: { public: publicClient, wallet: walletClient },
  })
  const account = walletClient.account!

  const hash = await token.write.mint([recipient, amount], { account, chain: walletClient.chain! })
  await publicClient.waitForTransactionReceipt({ hash })
}

export { loadArtifact }
