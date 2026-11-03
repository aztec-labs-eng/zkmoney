/**
 * A MetaMorpho stand-in over the sandbox DAI, and its share bridge: a Portal from the deployment's own PortalFactory
 * whose token is the vault share. The vault is this package's `contracts/` MockVault, which its build compiles.
 */
import { existsSync, readFileSync } from "fs"
import { fileURLToPath } from "url"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { Abi, Address, Hex } from "viem"

const ARTIFACT = fileURLToPath(
  new URL("../../contracts/out/MockVault.sol/MockVault.json", import.meta.url),
)

const VAULT_NAME = "Sandbox Vault"

/** The compiled MockVault. */
export function mockVaultArtifact(): { abi: Abi; bytecode: Hex } {
  if (!existsSync(ARTIFACT)) {
    throw new Error(
      `${ARTIFACT} is missing: run \`pnpm --filter @obsidion/sandbox-env build\` (needs Foundry)`,
    )
  }
  const { abi, bytecode } = JSON.parse(readFileSync(ARTIFACT, "utf8"))
  return { abi, bytecode: bytecode.object }
}

export interface VaultBridge {
  vault: Address
  portal: Address
  l2Token: string
  deployedAtBlock: string
}

export async function deployVaultBridge(params: {
  client: ExtendedViemWalletClient
  /** Turns the vault's knobs. */
  owner: EthAddress
  /** The deployment's DAI. */
  asset: Address
  /** Publishes the L2 token and deploys the Portal of `underlying` from the deployment's factory. */
  deployPortal: (underlying: Address) => Promise<{ portal: EthAddress; l2Token: string }>
}): Promise<VaultBridge> {
  const { abi, bytecode } = mockVaultArtifact()
  console.log(`Deploying ${VAULT_NAME} and its share portal...`)
  const deployedAtBlock = String(await params.client.getBlockNumber())
  const { address } = await deployL1Contract(params.client, abi, bytecode, [
    params.asset,
    VAULT_NAME,
    "svDAI",
    params.owner.toString(),
  ])
  const vault = address.toString() as Address
  const { portal, l2Token } = await params.deployPortal(vault)
  return { vault, portal: portal.toString() as Address, l2Token, deployedAtBlock }
}
