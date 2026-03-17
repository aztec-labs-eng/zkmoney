/**
 * ENS Setup Utilities
 *
 * Helpers for deploying a minimal ENS registry at the canonical address
 * on a local anvil instance and configuring the name hierarchy.
 */

import {
  type PublicClient,
  type WalletClient,
  type Address,
  keccak256,
  encodeAbiParameters,
  namehash,
  labelhash,
} from "viem"
import { existsSync, readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import ENSRegistryArtifact from "@ensdomains/ens-contracts/artifacts/contracts/registry/ENSRegistry.sol/ENSRegistry.json" with { type: "json" }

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

/** Canonical ENS Registry address (same on mainnet, goerli, sepolia, etc.) */
export const CANONICAL_ENS_ADDRESS = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e" as const

/** ENS Registry ABI from @ensdomains/ens-contracts */
export const ENSRegistryAbi = ENSRegistryArtifact.abi

/**
 * Load the compiled ENSRegistry artifact from forge output.
 */
function loadENSRegistryArtifact(): { abi: any; bytecode: `0x${string}` } {
  const repoRoot = findRepoRoot(__dirname)
  const artifactPath = join(repoRoot, "packages", "l1-bridge", "out", "ENSRegistry.sol", "ENSRegistry.json")
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object as `0x${string}`,
  }
}

/**
 * Compute the storage slot for a Solidity mapping entry.
 *
 * For `mapping(bytes32 => Record)` at base slot `baseSlot`:
 *   slot = keccak256(abi.encode(key, baseSlot))
 *
 * A struct stored at that slot uses consecutive slots for each field:
 *   field 0 at slot, field 1 at slot+1, etc.
 */
export function computeMappingSlot(key: `0x${string}`, baseSlot: bigint): `0x${string}` {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }],
      [key, baseSlot],
    ),
  )
}

/**
 * Deploy the ENS Registry at the canonical address using anvil_setCode/anvil_setStorageAt.
 *
 * 1. Deploy ENSRegistry to a temporary address
 * 2. Read its runtime bytecode
 * 3. Read the root owner storage slot
 * 4. Copy bytecode + storage to the canonical ENS address
 * 5. Verify the root owner is correct
 */
export async function deployEnsRegistryAtCanonical(
  walletClient: WalletClient,
  publicClient: PublicClient,
): Promise<Address> {
  const account = walletClient.account!
  const chain = walletClient.chain!
  const deployerAddress = account.address

  console.log("  Deploying ENSRegistry to temporary address...")
  const { abi, bytecode } = loadENSRegistryArtifact()

  const hash = await walletClient.deployContract({
    account,
    chain,
    abi,
    bytecode,
    args: [],
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  const tempAddress = receipt.contractAddress!
  console.log(`  Temp ENSRegistry at: ${tempAddress}`)

  // Read runtime bytecode from the temp deployment
  const runtimeBytecode = await publicClient.getCode({ address: tempAddress })
  if (!runtimeBytecode) {
    throw new Error("Failed to read runtime bytecode from temp ENSRegistry")
  }

  // Compute storage slot for records[bytes32(0)].owner
  // records mapping is at slot 0, key is bytes32(0)
  const rootNode = "0x0000000000000000000000000000000000000000000000000000000000000000" as `0x${string}`
  const rootSlot = computeMappingSlot(rootNode, 0n)

  // Read the root owner storage from temp deployment
  const rootOwnerStorage = await publicClient.getStorageAt({
    address: tempAddress,
    slot: rootSlot,
  })

  console.log(`  Copying bytecode to canonical address ${CANONICAL_ENS_ADDRESS}...`)

  // Set bytecode at canonical address
  await publicClient.transport.request({
    method: "anvil_setCode" as any,
    params: [CANONICAL_ENS_ADDRESS, runtimeBytecode],
  })

  // Set root owner storage at canonical address
  await publicClient.transport.request({
    method: "anvil_setStorageAt" as any,
    params: [CANONICAL_ENS_ADDRESS, rootSlot, rootOwnerStorage],
  })

  // Verify root owner at canonical address
  const rootOwner = await publicClient.readContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "owner",
    args: [rootNode as `0x${string}`],
  })

  if ((rootOwner as string).toLowerCase() !== deployerAddress.toLowerCase()) {
    throw new Error(
      `Root owner mismatch: expected ${deployerAddress}, got ${rootOwner}`,
    )
  }

  console.log(`  ENS Registry live at canonical address`)
  console.log(`  Root owner: ${deployerAddress}`)

  return CANONICAL_ENS_ADDRESS
}

/**
 * Set up the ENS name hierarchy: "" → "money" → "zk.money"
 * and assign the resolver to zk.money.
 */
export async function setupNameHierarchy(
  walletClient: WalletClient,
  publicClient: PublicClient,
  resolverAddress: Address,
): Promise<void> {
  const account = walletClient.account!
  const chain = walletClient.chain!
  const deployerAddress = account.address

  const rootNode = "0x0000000000000000000000000000000000000000000000000000000000000000" as `0x${string}`

  // Register .money TLD
  console.log("  Registering .money TLD...")
  const moneyLabel = labelhash("money")
  const setMoneyHash = await walletClient.writeContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "setSubnodeOwner",
    args: [rootNode, moneyLabel, deployerAddress],
    account,
    chain,
  })
  await publicClient.waitForTransactionReceipt({ hash: setMoneyHash })

  // Register zk.money
  console.log("  Registering zk.money...")
  const moneyNode = namehash("money")
  const zkLabel = labelhash("zk")
  const setZkHash = await walletClient.writeContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "setSubnodeOwner",
    args: [moneyNode, zkLabel, deployerAddress],
    account,
    chain,
  })
  await publicClient.waitForTransactionReceipt({ hash: setZkHash })

  // Set resolver on zk.money
  console.log(`  Setting resolver on zk.money → ${resolverAddress}...`)
  const zkMoneyNode = namehash("zk.money")
  const setResolverHash = await walletClient.writeContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "setResolver",
    args: [zkMoneyNode, resolverAddress],
    account,
    chain,
  })
  await publicClient.waitForTransactionReceipt({ hash: setResolverHash })

  // Verify
  const resolverResult = await publicClient.readContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "resolver",
    args: [zkMoneyNode],
  })
  console.log(`  zk.money resolver: ${resolverResult}`)
}
