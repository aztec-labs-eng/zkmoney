/**
 * Sky savings as a bridge of the sandbox deployment: USDS, DaiUsds and sUSDS (mainnet's on a fork, mocks otherwise)
 * and an sUSDS Portal from the deployment's own PortalFactory. The `sky` vault row moves into it.
 */
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { MintableTokenAbi, MintableTokenBytecode, deployProverSubsidy } from "@oxide/l1-contracts"
import { MockDaiUsdsAbi, MockDaiUsdsBytecode } from "@oxide/l1-contracts/abis/MockDaiUsds.js"
import { MockSUsdsAbi, MockSUsdsBytecode } from "@oxide/l1-contracts/abis/MockSUsds.js"
import type { Abi, Address, Hex } from "viem"

export interface SkyBridge {
  sUsds: Address
  daiUsds: Address
  portal: Address
  l2Token: string
  deployedAtBlock: string
  proverSubsidy: Address
}

export async function deploySkyBridge(params: {
  client: ExtendedViemWalletClient
  owner: EthAddress
  /** The deployment's DAI. */
  dai: Address
  /** Publishes the L2 token and deploys the Portal of `underlying` from the deployment's factory. */
  deployPortal: (underlying: Address) => Promise<{ portal: EthAddress; l2Token: string }>
  /** Sky's mainnet contracts, used in place of the mocks. */
  mainnet?: { usds: Address; sUsds: Address; daiUsds: Address }
}): Promise<SkyBridge> {
  const { client, dai } = params
  const owner = params.owner.toString() as Address
  const deploy = async (abi: Abi, bytecode: Hex, args: readonly unknown[]): Promise<Address> =>
    (await deployL1Contract(client, abi, bytecode, args)).address.toString() as Address

  const deployedAtBlock = String(await client.getBlockNumber())
  const { usds, daiUsds, sUsds } = params.mainnet ?? (await deployMockSky(deploy, dai, owner))

  console.log("Publishing zk-sUSDS and deploying its portal...")
  const { portal, l2Token } = await params.deployPortal(sUsds)
  const proverSubsidy = await deployProverSubsidy(client, params.owner, portal)
  return {
    sUsds,
    daiUsds,
    portal: portal.toString() as Address,
    l2Token,
    deployedAtBlock,
    proverSubsidy: proverSubsidy.toString() as Address,
  }
}

async function deployMockSky(
  deploy: (abi: Abi, bytecode: Hex, args: readonly unknown[]) => Promise<Address>,
  dai: Address,
  owner: Address,
): Promise<{ usds: Address; daiUsds: Address; sUsds: Address }> {
  console.log("Deploying the mock Sky L1 contracts...")
  const usds = await deploy(MintableTokenAbi, MintableTokenBytecode, ["USDS", "USDS", 18])
  const daiUsds = await deploy(MockDaiUsdsAbi, MockDaiUsdsBytecode, [dai, usds, owner])
  const sUsds = await deploy(MockSUsdsAbi, MockSUsdsBytecode, [usds, owner])
  return { usds, daiUsds, sUsds }
}
