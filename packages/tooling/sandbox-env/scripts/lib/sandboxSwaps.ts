/**
 * Swaps between the sandbox's DAI and WETH bridges, laid out as oxide's swap feature: a WETH Portal from the
 * deployment's own PortalFactory, a MultiStepExecutor per bridge, the Uniswap V3 and PortalDeposit adapters, and a
 * mock Universal Router and QuoterV2 that trade DAI and WETH at the price feed's $3,000. The router is the swaps' own:
 * swap-on-withdraw's prices WETH per USDC.
 */
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  MintableTokenAbi,
  MockUniversalRouterAbi,
  MockUniversalRouterBytecode,
  MockWETH9Abi,
  deployProverSubsidy,
} from "@oxide/l1-contracts"
import { MockQuoterV2Abi, MockQuoterV2Bytecode } from "@oxide/l1-contracts/abis/MockQuoterV2.js"
import {
  MultiStepExecutorAbi,
  MultiStepExecutorBytecode,
  PortalDepositAdapterAbi,
  PortalDepositAdapterBytecode,
  UniswapV3AdapterAbi,
  UniswapV3AdapterBytecode,
} from "@oxide/l1-contracts/multi_step_executor.js"
import type { Abi, Address, Hex, PublicClient } from "viem"

const ONE = 10n ** 18n
/** WETH per DAI in, at $3,000. */
const WETH_PER_DAI = ONE / 3000n
/** DAI per WETH in: 1% under $3,000, so a rate mixup shows in amounts. */
const DAI_PER_WETH = 2970n * ONE
const ROUTER_DAI_LIQUIDITY = 3_000_000n * ONE
const ROUTER_WETH_LIQUIDITY = 1_000n * ONE

export interface SandboxSwaps {
  weth: { portal: Address; l2Token: string; deployedAtBlock: string; proverSubsidy: Address }
  contracts: Record<string, string>
}

export async function deploySandboxSwaps(params: {
  client: ExtendedViemWalletClient
  publicClient: Pick<PublicClient, "waitForTransactionReceipt">
  owner: EthAddress
  dai: Address
  daiPortal: Address
  weth: Address
  /** The DAI executor's fee and its beneficiary, as the DAI bridge's plain executor takes. */
  daiFee: { fee: bigint; beneficiary: Address }
  /** Publishes the L2 token and deploys the Portal of `underlying` from the deployment's factory. */
  deployPortal: (underlying: Address) => Promise<{ portal: EthAddress; l2Token: string }>
}): Promise<SandboxSwaps> {
  const { client, dai, weth } = params
  const deploy = async (abi: Abi, bytecode: Hex, args: readonly unknown[]): Promise<Address> =>
    (await deployL1Contract(client, abi, bytecode, args)).address.toString() as Address
  const waitFor = async (hash: Hex) => {
    const receipt = await params.publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`swap setup tx ${hash} reverted`)
  }

  console.log("Publishing zk-WETH and deploying its portal...")
  const deployedAtBlock = String(await client.getBlockNumber())
  const { portal, l2Token } = await params.deployPortal(weth)
  const wethPortal = portal.toString() as Address
  const proverSubsidy = (
    await deployProverSubsidy(client, params.owner, portal)
  ).toString() as Address

  console.log("Deploying the swap executors, adapters and mock market...")
  const daiExecutor = await deploy(MultiStepExecutorAbi, MultiStepExecutorBytecode, [
    params.daiPortal,
    params.daiFee.fee,
    params.daiFee.beneficiary,
  ])
  const zero = "0x0000000000000000000000000000000000000000"
  const wethExecutor = await deploy(MultiStepExecutorAbi, MultiStepExecutorBytecode, [
    wethPortal,
    0n,
    zero,
  ])
  const router = await deploy(MockUniversalRouterAbi, MockUniversalRouterBytecode, [])
  const uniswapV3Adapter = await deploy(UniswapV3AdapterAbi, UniswapV3AdapterBytecode, [router])
  const portalDepositAdapter = await deploy(
    PortalDepositAdapterAbi,
    PortalDepositAdapterBytecode,
    [],
  )
  const uniswapV3Quoter = await deploy(MockQuoterV2Abi, MockQuoterV2Bytecode, [router])

  for (const [token, rate] of [
    [weth, WETH_PER_DAI],
    [dai, DAI_PER_WETH],
  ] as const) {
    await waitFor(
      await client.writeContract({
        address: router,
        abi: MockUniversalRouterAbi,
        functionName: "setRate",
        args: [token, rate],
      }),
    )
  }
  await waitFor(
    await client.writeContract({
      address: dai,
      abi: MintableTokenAbi,
      functionName: "mint",
      args: [router, ROUTER_DAI_LIQUIDITY],
    }),
  )
  await waitFor(
    await client.writeContract({
      address: weth,
      abi: MockWETH9Abi,
      functionName: "deposit",
      value: ROUTER_WETH_LIQUIDITY,
    }),
  )
  await waitFor(
    await client.writeContract({
      address: weth,
      abi: MockWETH9Abi,
      functionName: "transfer",
      args: [router, ROUTER_WETH_LIQUIDITY],
    }),
  )

  return {
    weth: { portal: wethPortal, l2Token, deployedAtBlock, proverSubsidy },
    contracts: {
      uniswapV3Adapter,
      portalDepositAdapter,
      uniswapV3Quoter,
      "multiStepExecutor.dai": daiExecutor,
      "multiStepExecutor.weth": wethExecutor,
    },
  }
}
