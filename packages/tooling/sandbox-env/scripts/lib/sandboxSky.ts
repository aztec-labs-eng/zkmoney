/**
 * Sky savings as a bridge of the sandbox deployment, laid out as staging's: USDS, DaiUsds and sUSDS (mainnet's on a
 * fork, mocks otherwise), an sUSDS
 * Portal from the deployment's own PortalFactory, the SkyWithdrawalExecutor that redeems the Portal's withdrawals to
 * DAI, and the SkyEscrowFactory that moves funds between the DAI and sUSDS Portals.
 */
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { MintableTokenAbi, MintableTokenBytecode, deployProverSubsidy } from "@oxide/l1-contracts"
import { MockDaiUsdsAbi, MockDaiUsdsBytecode } from "@oxide/l1-contracts/abis/MockDaiUsds.js"
import { MockSUsdsAbi, MockSUsdsBytecode } from "@oxide/l1-contracts/abis/MockSUsds.js"
import {
  SkyEscrowFactoryAbi,
  SkyEscrowFactoryBytecode,
} from "@oxide/l1-contracts/abis/SkyEscrowFactory.js"
import {
  SkyWithdrawalExecutorAbi,
  SkyWithdrawalExecutorBytecode,
} from "@oxide/l1-contracts/abis/SkyWithdrawalExecutor.js"
import type { Abi, Address, Hex } from "viem"

export interface SkyBridge {
  sUsds: Address
  daiUsds: Address
  portal: Address
  l2Token: string
  deployedAtBlock: string
  /** Redeems a withdrawal's shares to DAI. */
  skyWithdrawalExecutor: Address
  proverSubsidy: Address
  skyEscrowFactory: Address
}

export async function deploySkyBridge(params: {
  client: ExtendedViemWalletClient
  owner: EthAddress
  /** The deployment's DAI. */
  dai: Address
  daiPortal: Address
  priceFeed: EthAddress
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
  const portalAddress = portal.toString() as Address
  const route = { dai, usds, sUsds, daiUsds }
  const skyWithdrawalExecutor = await deploy(
    SkyWithdrawalExecutorAbi,
    SkyWithdrawalExecutorBytecode,
    [portalAddress, route, owner, params.priceFeed.toString()],
  )
  const proverSubsidy = await deployProverSubsidy(client, params.owner, portal)
  const skyEscrowFactory = await deploy(SkyEscrowFactoryAbi, SkyEscrowFactoryBytecode, [
    route,
    params.daiPortal,
    portalAddress,
    skyWithdrawalExecutor,
  ])
  return {
    sUsds,
    daiUsds,
    portal: portalAddress,
    l2Token,
    deployedAtBlock,
    skyWithdrawalExecutor,
    proverSubsidy: proverSubsidy.toString() as Address,
    skyEscrowFactory,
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
