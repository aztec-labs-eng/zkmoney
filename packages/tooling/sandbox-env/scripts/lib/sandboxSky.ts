/**
 * Sky savings as a bridge of the sandbox deployment: USDS, DaiUsds and sUSDS (mocks, or the contracts the caller
 * names), and an sUSDS Portal from the deployment's own PortalFactory. The deployment's `MultiStepExecutor` moves
 * funds between it and the DAI bridge, and the profile lists it as a savings portal.
 */
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { MintableTokenAbi, MintableTokenBytecode } from "@obsidion/l1-contracts/artifacts.js"
import { deployProverSubsidy } from "@oxide/l1-contracts/deploy/index.js"
import { MockDaiUsdsAbi, MockDaiUsdsBytecode } from "@obsidion/l1-contracts/abis/MockDaiUsds.js"
import { MockSUsdsAbi, MockSUsdsBytecode } from "@obsidion/l1-contracts/abis/MockSUsds.js"
import type { Abi, Address, Hex } from "viem"
import type { SkyContracts } from "./sandboxFork.js"

type Deploy = (abi: Abi, bytecode: Hex, args: readonly unknown[]) => Promise<Address>

/** The sUSDS bridge's forwarding-table row key, which config-service's sandbox profile finds the bridge by. */
export const SKY_ROW = "susds"

export interface SkyBridge {
  sUsds: Address
  /** The DAI/USDS converter a move steps through. */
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
  /** Sky contracts already on the L1, bound in place of the mocks. */
  existing?: Omit<SkyContracts, "dai">
}): Promise<SkyBridge> {
  const { client, dai } = params
  const owner = params.owner.toString() as Address
  const deploy: Deploy = async (abi, bytecode, args) =>
    (await deployL1Contract(client, abi, bytecode, args)).address.toString() as Address

  const deployedAtBlock = String(await client.getBlockNumber())
  const { daiUsds, sUsds } = params.existing ?? (await deployMockSky(deploy, dai, owner))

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
  deploy: Deploy,
  dai: Address,
  owner: Address,
): Promise<Omit<SkyContracts, "dai">> {
  console.log("Deploying the Sky L1 contracts...")
  const usds = await deploy(MintableTokenAbi, MintableTokenBytecode, ["USDS", "USDS", 18])
  const daiUsds = await deploy(MockDaiUsdsAbi, MockDaiUsdsBytecode, [dai, usds, owner])
  const sUsds = await deploy(MockSUsdsAbi, MockSUsdsBytecode, [usds, owner])
  return { usds, daiUsds, sUsds }
}
