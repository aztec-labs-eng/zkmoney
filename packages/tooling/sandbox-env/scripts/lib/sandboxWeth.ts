/**
 * ETH as a bridge of the sandbox deployment, laid out as mainnet's: a WETH9 token, its Portal from the deployment's own
 * PortalFactory with mainnet's transaction cap, and the MultiStepExecutor with the WethAdapter that pays a withdrawal
 * out as ETH. The profile lists the bridge as the investing asset `eth`.
 */
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import { EXECUTOR_PROJECT, type OxideFeature } from "@obsidion/core/oxide"
import {
  MockWETH9Abi,
  MockWETH9Bytecode,
  MultiStepExecutorAbi,
  MultiStepExecutorBytecode,
  WethAdapterAbi,
  WethAdapterBytecode,
} from "@obsidion/l1-contracts/artifacts.js"
import { deployProverSubsidy } from "@oxide/l1-contracts/deploy/index.js"
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { multiStepFeature } from "./holdingFeatures.js"
import type { SandboxFeature } from "../sandboxManifest.js"

/** The WETH bridge's forwarding-table row key: the bridge is `brg-weth-<label>`. */
export const WETH_ROW = "weth"
const ONE_WETH = 10n ** 18n
/** The WETH Portal's `TX_AMOUNT_CAP` and its L2 token's `maxNoteAmount`: mainnet's 3 WETH. */
export const WETH_TX_AMOUNT_CAP = 3n * ONE_WETH
/** The WETH row's deposit sweep tip: 0.0001 WETH, close to DAI's 0.25 at the sandbox feed's $3,000 an ETH. */
export const WETH_DEPOSIT_SWEEP_TIP = ONE_WETH / 10_000n

export interface WethBridge {
  weth: Address
  portal: Address
  l2Token: string
  deployedAtBlock: string
  proverSubsidy: Address
  /** The deployment's `multistep` feature: the executor, and the adapter that unwraps this WETH. */
  multiStep: SandboxFeature
}

/** The `multistep` feature of an executor whose one adapter is the WethAdapter, as mainnet's names both. */
export const wethMultiStepFeature = (contracts: {
  multiStepExecutor: Address
  wethAdapter: Address
  weth: Address
  wethCode: Hex
}): SandboxFeature =>
  multiStepFeature(
    { multiStepExecutor: contracts.multiStepExecutor, wethAdapter: contracts.wethAdapter },
    { wethAddress: contracts.weth.toLowerCase(), wethCodeHash: keccak256(contracts.wethCode) },
  )

export async function deployWethBridge(params: {
  client: ExtendedViemWalletClient
  owner: EthAddress
  /** Publishes the L2 token and deploys the Portal of `underlying` from the deployment's factory. */
  deployPortal: (
    underlying: Address,
    txAmountCap: bigint,
  ) => Promise<{ portal: EthAddress; l2Token: string }>
}): Promise<WethBridge> {
  const { client } = params
  const deploy = async (abi: Abi, bytecode: Hex, args: readonly unknown[]) =>
    (await deployL1Contract(client, abi, bytecode, args)).address.toString() as Address

  const deployedAtBlock = String(await client.getBlockNumber())
  console.log("Deploying WETH, publishing its L2 token and deploying its portal...")
  const weth = await deploy(MockWETH9Abi, MockWETH9Bytecode, [])
  const { portal, l2Token } = await params.deployPortal(weth, WETH_TX_AMOUNT_CAP)
  const proverSubsidy = await deployProverSubsidy(client, params.owner, portal)
  const multiStepExecutor = await deploy(MultiStepExecutorAbi, MultiStepExecutorBytecode, [])
  const wethAdapter = await deploy(WethAdapterAbi, WethAdapterBytecode, [weth])
  const wethCode = await client.getCode({ address: weth })
  if (!wethCode) throw new Error(`WETH ${weth} has no code`)
  return {
    weth,
    portal: portal.toString() as Address,
    l2Token,
    deployedAtBlock,
    proverSubsidy: proverSubsidy.toString() as Address,
    multiStep: wethMultiStepFeature({ multiStepExecutor, wethAdapter, weth, wethCode }),
  }
}

/** The WETH a deployment's `multistep` feature binds, lower case; undefined when it has none. */
export function deploymentWeth(deployment: {
  features?: readonly Pick<OxideFeature, "project" | "variables">[]
}): Address | undefined {
  const executor = deployment.features?.find(({ project }) => project === EXECUTOR_PROJECT)
  const weth = executor?.variables.wethAddress
  return typeof weth === "string" ? (weth.toLowerCase() as Address) : undefined
}

/** Whether `token` is the WETH `deployment` binds: a token that is wrapped, where the others are minted. */
export const isDeploymentWeth = (
  deployment: Parameters<typeof deploymentWeth>[0],
  token: string,
): boolean => deploymentWeth(deployment) === token.toLowerCase()

const wethAbi = parseAbi([
  "function deposit() payable",
  "function transfer(address to, uint256 amount) returns (bool)",
])

/**
 * Wraps `amount` of the sender's ETH into `weth`, held by `to` or else the sender. WETH has no mint, so every
 * funding path wraps. Returns the wrap's transaction and, when `to` is another address, the transfer's.
 */
export async function wrapEth(params: {
  l1RpcUrl: string
  senderKey: Hex
  weth: Address
  amount: bigint
  to?: Address
}): Promise<{ wrapHash: Hex; transferHash?: Hex }> {
  const account = privateKeyToAccount(params.senderKey)
  const transport = http(params.l1RpcUrl)
  const publicClient = createPublicClient({ chain: foundry, transport })
  const walletClient = createWalletClient({ account, chain: foundry, transport })
  const mined = async (hash: Hex): Promise<Hex> => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`WETH tx ${hash} reverted`)
    return hash
  }
  const token = { address: params.weth, abi: wethAbi } as const
  const wrapHash = await mined(
    await walletClient.writeContract({ ...token, functionName: "deposit", value: params.amount }),
  )
  if (!params.to || params.to.toLowerCase() === account.address.toLowerCase()) return { wrapHash }
  const transferHash = await mined(
    await walletClient.writeContract({
      ...token,
      functionName: "transfer",
      args: [params.to, params.amount],
    }),
  )
  return { wrapHash, transferHash }
}
