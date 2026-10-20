/**
 * Sky savings as a bridge of the sandbox deployment, laid out as staging's: mock USDS, DaiUsds and sUSDS, an sUSDS
 * Portal from the deployment's own PortalFactory, the SkyWithdrawalExecutor that redeems the Portal's withdrawals to
 * DAI, and the SkyEscrowFactory that moves funds between the DAI and sUSDS Portals.
 */
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TestERC20Abi, TestERC20Bytecode, deployProverSubsidy } from "@oxide/l1-contracts"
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
  portal: Address
  l2Token: string
  deployedAtBlock: string
  /** Redeems a withdrawal's shares to DAI. */
  skyWithdrawalExecutor: Address
  /** The executor's own withdrawal subsidy, which pays in DAI. */
  withdrawalSubsidy: Address
  proverSubsidy: Address
  skyEscrowFactory: Address
}

export async function deploySkyBridge(params: {
  client: ExtendedViemWalletClient
  owner: EthAddress
  /** The deployment's DAI, owned by the client's account so it can make the converter a minter. */
  dai: Address
  daiPortal: Address
  priceFeed: EthAddress
  /** Publishes the L2 token and deploys the Portal of `underlying` from the deployment's factory. */
  deployPortal: (underlying: Address) => Promise<{ portal: EthAddress; l2Token: string }>
}): Promise<SkyBridge> {
  const { client, dai } = params
  const owner = params.owner.toString() as Address
  const deploy = async (abi: Abi, bytecode: Hex, args: readonly unknown[]): Promise<Address> =>
    (await deployL1Contract(client, abi, bytecode, args)).address.toString() as Address

  console.log("Deploying the Sky L1 contracts...")
  const deployedAtBlock = String(await client.getBlockNumber())
  const usds = await deploy(TestERC20Abi, TestERC20Bytecode, ["USDS", "USDS", owner])
  const daiUsds = await deploy(MockDaiUsdsAbi, MockDaiUsdsBytecode, [dai, usds, owner])
  const sUsds = await deploy(MockSUsdsAbi, MockSUsdsBytecode, [usds, owner])
  // The converter mints each token for the other, and the vault mints the USDS its yield pays.
  for (const [token, minter] of [
    [dai, daiUsds],
    [usds, daiUsds],
    [usds, sUsds],
  ] as const) {
    const hash = await client.writeContract({
      address: token,
      abi: TestERC20Abi,
      functionName: "addMinter",
      args: [minter],
    })
    if ((await client.waitForTransactionReceipt({ hash })).status !== "success") {
      throw new Error(`addMinter(${minter}) on ${token} reverted`)
    }
  }

  console.log("Publishing zk-sUSDS and deploying its portal...")
  const { portal, l2Token } = await params.deployPortal(sUsds)
  const portalAddress = portal.toString() as Address
  const route = { dai, usds, sUsds, daiUsds }
  const skyWithdrawalExecutor = await deploy(
    SkyWithdrawalExecutorAbi,
    SkyWithdrawalExecutorBytecode,
    [portalAddress, route, owner, params.priceFeed.toString()],
  )
  const withdrawalSubsidy = (await client.readContract({
    address: skyWithdrawalExecutor,
    abi: SkyWithdrawalExecutorAbi,
    functionName: "SUBSIDY",
  })) as Address
  const proverSubsidy = await deployProverSubsidy(client, params.owner, portal)
  const skyEscrowFactory = await deploy(SkyEscrowFactoryAbi, SkyEscrowFactoryBytecode, [
    route,
    params.daiPortal,
    portalAddress,
    skyWithdrawalExecutor,
  ])
  return {
    sUsds,
    portal: portalAddress,
    l2Token,
    deployedAtBlock,
    skyWithdrawalExecutor,
    withdrawalSubsidy,
    proverSubsidy: proverSubsidy.toString() as Address,
    skyEscrowFactory,
  }
}
