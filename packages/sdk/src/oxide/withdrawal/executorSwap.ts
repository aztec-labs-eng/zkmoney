/**
 * A withdrawal as ETH on the deployment's `MultiStepExecutor`: the release pays the protocol fee to
 * the deployment's fee jar, buys USDC with the rest of the DAI through Maker's PSM, swaps it to WETH
 * through Uniswap V3 and unwraps it to the recipient, in one L1 transaction. A swap that cannot pay
 * the burn's ETH floor reverts the release, and the recovery account can then `recover` the DAI.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WalletError } from "@obsidion/core/errors"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import {
  adapters,
  decodeMultiStepPayload,
  withdrawalRoute,
  type CompiledRoute,
  type MultiStepPayload,
} from "@obsidion/l1-contracts/multi_step/index.js"
import { MAINNET_USDC, MAINNET_WETH } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  MakerPsmAdapterAbi,
  UniswapV3AdapterAbi,
  WethAdapterAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import { quoteStep } from "../holdings/conversion.js"
import { PSM_MAINNET } from "../holdings/conversions/psm.js"
import { executorAdapter } from "../holdings/holdingDeployment.js"
import {
  bufferedMinOut,
  routeTip,
  simulateExecutorRoute,
  type QuoteClient,
} from "../holdings/moveQuote.js"
import { MOVE_RECOVERY_CHUNKS } from "../holdings/moveRoute.js"
import type { RelayerTipEstimate } from "../tip/l1OperationQuote.js"
import { PAR_TIP_TOKEN, type EthUsdSource } from "../tip/tipQuote.js"
import { stableConversionMinOut } from "./executorBridgeOut.js"
import type { ExecutorRouteDeployment } from "./executorUnwrap.js"
import { withdrawalRecoveryChunks } from "./plainWithdrawal.js"

/** The executor's adapters the ETH route calls. */
export const EXECUTOR_SWAP_ADAPTERS = ["makerPsm", "uniswapV3", "weth"] as const

/** The release lands hours after the quote, once the burn's checkpoint is proven. */
export const ETH_SWAP_BUFFER_BPS = 200n

/** The Uniswap V3 USDC–WETH pool the route swaps through: 0.05%. */
const USDC_WETH_POOL_FEE = 500

/** The least ETH a swap the quote priced at `expectedOut` commits to. */
export function executorSwapMinOut(expectedOut: bigint): bigint {
  return bufferedMinOut(expectedOut, ETH_SWAP_BUFFER_BPS)
}

export interface ExecutorSwapArgs {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  /** The release's tip, in DAI. */
  relayerTip: bigint
  /** The protocol fee the fee jar takes, in DAI. */
  fee: bigint
  recipient: Address
  /** The least ETH the recipient gets, wei. */
  minOut: bigint
  /** Who may take the burn back with `MultiStepExecutor.recover`. */
  recovery: { salt: Fr; account: Address }
  /** What the salt derives from; the burn's memo carries it. */
  nonce: Hex
}

export interface ExecutorSwap {
  operation: WithdrawOperation
  payload: MultiStepPayload
}

/**
 * The burn to the executor that pays `recipient` in ETH. Throws `move.routeTooLong` when its
 * recovery data takes more than a sponsored withdrawal's budget.
 */
export function buildExecutorSwap(
  deployment: ExecutorRouteDeployment,
  args: ExecutorSwapArgs,
): ExecutorSwap {
  if (BigInt(args.recovery.account) === 0n) {
    throw new Error("buildExecutorSwap: the recovery account must be nonzero")
  }
  const route = compileExecutorSwap(deployment, {
    recipient: args.recipient,
    usdcMinOut: stableConversionMinOut(args),
    minOut: args.minOut,
  })
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    feePoolCut: { amount: args.fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: route,
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    recoveryMemo: encodeWithdrawalMemo({ executorSwap: { nonce: args.nonce } }),
  })
  const chunks = withdrawalRecoveryChunks(operation)
  if (chunks > MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "move.routeTooLong",
      `the swap's recovery data takes ${chunks} chunks, over ${MOVE_RECOVERY_CHUNKS}`,
    )
  }
  return { operation, payload: decodeMultiStepPayload(operation.userPayload) }
}

/** What a withdrawal of `amount` as ETH pays the relayer and the recipient. */
export interface ExecutorSwapQuote {
  tip: RelayerTipEstimate & { routeGas: bigint }
  /** The ETH the route pays at the current prices, wei. Absent when the tip leaves nothing. */
  amountOut?: bigint
}

/** The release tip the simulation pays: nonzero, so the measured gas counts the tip's transfer. */
const SIMULATION_TIP = 1n

/**
 * Prices a withdrawal of `amount` as ETH: the release's tip, by simulating the route to `recipient`
 * at the floors the burn will carry, then the ETH the route pays after the fee and that tip. A
 * recipient that refuses ETH fails the simulation.
 */
export async function quoteExecutorSwap(
  client: QuoteClient,
  eth: EthUsdSource,
  deployment: ExecutorRouteDeployment,
  args: { amount: bigint; proverTip: bigint; fee: bigint; recipient: Address },
): Promise<ExecutorSwapQuote> {
  const { makerPsm, uniswapV3 } = executorSwapAdapters(deployment)
  const psm = psmOf(deployment)
  const ethOut = async (relayerTip: bigint) => {
    const daiIn = args.amount - args.proverTip - args.fee - relayerTip
    const usdc = await quoteStep(client, makerPsm.buyGem({ psm, minOut: 0n }), daiIn)
    return quoteStep(client, uniswapV3.exactIn({ path: USDC_TO_WETH, minOut: 0n }), usdc)
  }
  const floors = { ...args, relayerTip: SIMULATION_TIP }
  const route = compileExecutorSwap(deployment, {
    recipient: args.recipient,
    usdcMinOut: stableConversionMinOut(floors),
    minOut: executorSwapMinOut(await ethOut(SIMULATION_TIP)),
  })
  const tip = await routeTip(client, eth, PAR_TIP_TOKEN, () =>
    simulateExecutorRoute(
      client,
      { executor: deployment.executor.address as Address },
      { portal: deployment.portal, token: deployment.token },
      // The payload holds the fee's transfer to the fee jar ahead of the route's.
      {
        ...route,
        transfers: [{ amount: args.fee, recipient: deployment.feeJar }, ...route.transfers],
      },
      { executed: args.amount - args.proverTip, relayerTip: SIMULATION_TIP },
    ),
  )
  if (tip.relayerTip >= args.amount - args.proverTip - args.fee) return { tip }
  return { tip, amountOut: await ethOut(tip.relayerTip) }
}

/** What an executor swap's payload names, read back on a device that did not make it. */
export interface ExecutorSwapRoute {
  recipient: Address
  /** The least ETH the recipient gets, wei. */
  minOut: bigint
  /** The protocol fee the route's transfer pays. */
  fee: bigint
  /** The adapter that unwraps the WETH and pays the recipient. */
  wethAdapter: Address
}

/**
 * The swap a payload runs: one fee transfer, then the PSM, a Uniswap V3 swap to WETH and the
 * unwrap to the recipient. Anything else reads as no swap.
 */
export function decodeExecutorSwap(payload: MultiStepPayload): ExecutorSwapRoute | undefined {
  const [buy, swap, unwrap] = payload.steps
  const [transfer, ...extra] = payload.transfers
  if (!buy || !swap || !unwrap || payload.steps.length !== 3 || !transfer || extra.length > 0) {
    return undefined
  }
  const decoded = decodeCalls([buy.data, swap.data, unwrap.data])
  if (!decoded) return undefined
  const [bought, swapped, unwrapped] = decoded
  if (
    bought.functionName !== "psmBuyGem" ||
    swapped.functionName !== "uniswapV3ExactIn" ||
    unwrapped.functionName !== "unwrapWeth"
  ) {
    return undefined
  }
  return {
    recipient: getAddress(unwrapped.args[1]),
    minOut: swapped.args[2],
    fee: transfer.amount,
    wethAdapter: getAddress(unwrap.target),
  }
}

const ROUTE_ABI = [...MakerPsmAdapterAbi, ...UniswapV3AdapterAbi, ...WethAdapterAbi] as const

function decodeCalls(data: readonly [Hex, Hex, Hex]) {
  try {
    return data.map((call) => decodeFunctionData({ abi: ROUTE_ABI, data: call })) as [
      ReturnType<typeof decodeFunctionData<typeof ROUTE_ABI>>,
      ReturnType<typeof decodeFunctionData<typeof ROUTE_ABI>>,
      ReturnType<typeof decodeFunctionData<typeof ROUTE_ABI>>,
    ]
  } catch {
    return undefined
  }
}

const USDC = MAINNET_USDC.toString() as Address
const WETH = MAINNET_WETH.toString() as Address

const USDC_TO_WETH = {
  tokenIn: USDC,
  hops: [{ fee: USDC_WETH_POOL_FEE, tokenOut: WETH }],
} as const

function executorSwapAdapters(deployment: ExecutorRouteDeployment) {
  const { executor } = deployment
  return adapters({
    chainId: 1n,
    configs: {
      makerPsm: { address: executorAdapter(executor, "makerPsm") },
      uniswapV3: { address: executorAdapter(executor, "uniswapV3") },
      weth: { address: executorAdapter(executor, "weth"), weth: WETH },
    },
  })
}

function psmOf(deployment: ExecutorRouteDeployment) {
  return { address: getAddress(PSM_MAINNET.litePsm), stable: deployment.token, gem: USDC }
}

/** The route the remainder runs: the PSM, the Uniswap V3 swap, then the unwrap to `recipient`. */
function compileExecutorSwap(
  deployment: ExecutorRouteDeployment,
  terms: { recipient: Address; usdcMinOut: bigint; minOut: bigint },
): CompiledRoute {
  const { makerPsm, uniswapV3, weth } = executorSwapAdapters(deployment)
  return withdrawalRoute({ token: deployment.token }).remainder((lane) =>
    lane
      .step(makerPsm.buyGem({ psm: psmOf(deployment), minOut: terms.usdcMinOut }))
      .step(uniswapV3.exactIn({ path: USDC_TO_WETH, minOut: terms.minOut }))
      .step(weth.unwrap())
      .to(terms.recipient),
  )
}
