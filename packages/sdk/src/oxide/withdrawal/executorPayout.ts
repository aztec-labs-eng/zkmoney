/**
 * A withdrawal to its recipient on the deployment's `MultiStepExecutor`: the release pays the
 * relayer its tip, the fee jar the protocol fee and the recipient the rest.
 *
 * A plain payout pays the burned token. No step runs, so the route has nothing that can fail. A
 * swapped payout converts DAI to USDC or USDT, sells a share of it for ETH, or both. A swap that
 * misses its floor reverts the whole release, and the recovery account can then `recover` the DAI.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { deploymentMultiStepExecutor, type MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import { MAINNET_CHAIN_ID, MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  decodeMultiStepPayload,
  withdrawalRoute,
  type BuildLane,
  type CompiledRoute,
  type MultiStepPayload,
} from "@obsidion/l1-contracts/multi_step/index.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { getAddress, isAddressEqual, zeroAddress, type Address, type Hex } from "viem"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import { quoteStep } from "../holdings/conversion.js"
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
import { decodeUsdcToEth, usdcToEthSteps } from "./executorSwap.js"
import type { ExecutorRouteDeployment } from "./executorUnwrap.js"
import { withdrawalRecoveryChunks } from "./plainWithdrawal.js"
import {
  curveConversion,
  decodeStableConversion,
  psmConversion,
  stableConversion,
  type ExecutorStablecoin,
  type StableConversion,
} from "./stableConversion.js"
import { stablecoinPayoutMinOut } from "./stablecoinPayoutQuote.js"

/** A route on the executor: where it runs, and the protocol fee its payload pays the fee jar. */
export interface ExecutorRail {
  deployment: ExecutorRouteDeployment
  /** In the burned token's units. */
  fee: bigint
}

/**
 * The payout never fails, so nobody needs its `recover`: its recovery commits to the recipient
 * under a zero salt, which shows nothing the payload does not.
 */
const PAYOUT_RECOVERY_SALT = Fr.ZERO

/**
 * The burn to the executor that pays `recipient`. It offers `WITHDRAW_RELAYER_TIP`, and throws when
 * the tips and the fee leave the recipient nothing. Its memo is empty: the payload names it all.
 */
export function buildExecutorPayout(
  { deployment, fee }: ExecutorRail,
  burn: { from: AztecAddress; recipient: EthAddress; amount: bigint; proverTip: bigint },
): WithdrawOperation {
  const recipient = getAddress(burn.recipient.toString())
  assertPayoutRecipient(deployment.executor, recipient)
  const { operation } = buildMultiStepWithdrawal({
    from: burn.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: burn.amount,
    proverTip: burn.proverTip,
    relayerTip: WITHDRAW_RELAYER_TIP,
    feePoolCut: { amount: fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: compileExecutorPayout(deployment, recipient),
    recipient: burn.recipient,
    recoveryAccount: burn.recipient,
    recoverySalt: PAYOUT_RECOVERY_SALT,
  })
  return operation
}

/**
 * Throws `withdraw.addressBlocked` when `recipient` is the executor or one of its adapters: anyone
 * can take what a release leaves there.
 */
export function assertPayoutRecipient(executor: MultiStepExecutor, recipient: Address): void {
  const contracts = [executor.address, ...Object.values(executor.adapters)]
  if (contracts.some((contract) => isAddressEqual(getAddress(contract), recipient))) {
    throw new WalletError("withdraw.addressBlocked", `${recipient} is the executor or its adapter`)
  }
}

/** What a payout's payload names, read back on a device that did not make it. */
export interface ExecutorPayoutRoute {
  recipient: Address
  /** The protocol fee the payload pays the fee jar. */
  fee: bigint
}

/**
 * The payout a payload runs: at most one transfer, the protocol fee to `feeJar`, and no step, so
 * the rest goes to the recipient. Anything else reads as no payout.
 */
export function decodeExecutorPayout(
  payload: MultiStepPayload,
  feeJar: Address | undefined,
): ExecutorPayoutRoute | undefined {
  const [fee, ...others] = payload.transfers
  const recipient = getAddress(payload.remainderRecipient)
  if (payload.steps.length > 0 || others.length > 0 || recipient === zeroAddress) return undefined
  if (fee && !(feeJar && isAddressEqual(getAddress(fee.recipient), feeJar))) return undefined
  return { recipient, fee: fee?.amount ?? 0n }
}

function compileExecutorPayout(
  { token }: ExecutorRouteDeployment,
  recipient: Address,
): CompiledRoute {
  return withdrawalRoute({ token }).remainder((lane) => lane.to(recipient))
}

/** What a swapped payout pays the recipient beside its ETH. */
export type ExecutorPayoutOutput = "DAI" | ExecutorStablecoin

/** The share of a payout the release sells for ETH. */
export interface ExecutorGasShare {
  /** The DAI it sells. */
  dai: bigint
  /** The least ETH it pays the recipient, wei. */
  minOut: bigint
}

/** ETH moves more than a stablecoin between the quote and the release, hours later. */
export const GAS_SHARE_BUFFER_BPS = 500n

/** The least ETH a gas share the quote priced at `expectedOut` commits to. */
export function gasShareMinOut(expectedOut: bigint): bigint {
  return bufferedMinOut(expectedOut, GAS_SHARE_BUFFER_BPS)
}

/** The executor's adapters a swapped payout calls. */
export function executorPayoutAdapters(
  output: ExecutorPayoutOutput,
  gasShare: boolean,
): readonly string[] {
  const converts = output === "DAI" ? [] : [output === "USDC" ? "makerPsm" : "curve"]
  const sells = gasShare ? [output === "USDC" ? "curve" : "makerPsm", "uniswapV3", "weth"] : []
  return [...converts, ...sells]
}

const SWAPPED_PAYOUT_ADAPTERS = (["USDC", "USDT"] as const).flatMap((output) =>
  executorPayoutAdapters(output, true),
)

/**
 * Whether a deployment pays out USDC, USDT and a gas share: it pays mainnet DAI on mainnet, where
 * alone the swaps run, and its stablecoin withdrawal executor or its `MultiStepExecutor` runs them.
 */
export function stablecoinSwapsOffered({
  chainId,
  token,
  stablecoinWithdrawalExecutor,
  features = [],
}: Partial<
  Pick<OxideEnvTuple, "chainId" | "token" | "stablecoinWithdrawalExecutor" | "features">
>): boolean {
  if (chainId !== MAINNET_CHAIN_ID.toString() || token === undefined) return false
  if (!EthAddress.fromString(token).equals(MAINNET_DAI)) return false
  const adapters = deploymentMultiStepExecutor(features)?.adapters
  return !!stablecoinWithdrawalExecutor || SWAPPED_PAYOUT_ADAPTERS.every((kind) => adapters?.[kind])
}

export interface SwappedExecutorPayoutArgs {
  from: AztecAddress
  recipient: Address
  amount: bigint
  proverTip: bigint
  /** The release's tip, in DAI. */
  relayerTip: bigint
  output: ExecutorPayoutOutput
  /** The least the recipient gets, in `output`'s units. DAI has no floor: it is paid as is. */
  minOut: bigint
  gas?: ExecutorGasShare
  /** Who may take the burn back with `MultiStepExecutor.recover`. */
  recovery: { salt: Fr; account: Address }
  /** What the salt derives from; the burn's memo carries it. */
  nonce: Hex
}

/**
 * The burn to the executor that pays `recipient` a swapped payout. Throws `move.routeTooLong` when
 * its recovery data takes more than a sponsored withdrawal's budget.
 */
export function buildSwappedExecutorPayout(
  { deployment, fee }: ExecutorRail,
  args: SwappedExecutorPayoutArgs,
): { operation: WithdrawOperation; payload: MultiStepPayload } {
  if (BigInt(args.recovery.account) === 0n) {
    throw new Error("buildSwappedExecutorPayout: the recovery account must be nonzero")
  }
  if (args.output === "DAI" && !args.gas) {
    throw new Error("buildSwappedExecutorPayout: DAI without a gas share swaps nothing")
  }
  if (args.output !== "DAI" && args.minOut <= 0n) {
    throw new Error("buildSwappedExecutorPayout: a converted payout needs a minimum")
  }
  assertPayoutRecipient(deployment.executor, args.recipient)
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    feePoolCut: { amount: fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: compileSwappedPayout(deployment, {
      ...args,
      payoutDai: payoutDai({ ...args, fee, daiForGas: args.gas?.dai ?? 0n }),
    }),
    recipient: EthAddress.fromString(args.recipient),
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    recoveryMemo: encodeWithdrawalMemo({ executorPayout: { nonce: args.nonce } }),
  })
  const chunks = withdrawalRecoveryChunks(operation)
  if (chunks > MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "move.routeTooLong",
      `the payout's recovery data takes ${chunks} chunks, over ${MOVE_RECOVERY_CHUNKS}`,
    )
  }
  return { operation, payload: decodeMultiStepPayload(operation.userPayload) }
}

/** What a swapped payout of `amount` pays the relayer and the recipient. */
export interface SwappedExecutorPayoutQuote {
  tip: RelayerTipEstimate & { routeGas: bigint }
  /**
   * What the recipient gets now, in `output`'s units. Absent when the tip leaves nothing, or 0
   * beside a gas share: the burn then adds what the gas costs on top of the quoted amount.
   */
  amountOut?: bigint
  /** The ETH the gas share buys now, wei. Absent without one. */
  gasOut?: bigint
}

/** The release tip the simulation pays: nonzero, so the measured gas counts the tip's transfer. */
const SIMULATION_TIP = 1n

/**
 * Prices a swapped payout of `amount`: the release's tip, by simulating the route to `recipient`
 * at the floors the burn will carry, then what the route pays after the fee, that tip and the gas
 * share. A recipient that refuses the ETH fails the simulation.
 */
export async function quoteSwappedExecutorPayout(
  client: QuoteClient,
  eth: EthUsdSource,
  { deployment, fee }: ExecutorRail,
  args: {
    recipient: Address
    amount: bigint
    proverTip: bigint
    output: ExecutorPayoutOutput
    /** DAI the release sells for ETH. */
    daiForGas: bigint
  },
): Promise<SwappedExecutorPayoutQuote> {
  const { output, daiForGas, recipient } = args
  const daiAfter = (relayerTip: bigint) => payoutDai({ ...args, fee, relayerTip })
  const outOf = async (dai: bigint) =>
    output === "DAI" ? dai : quoteStep(client, stableConversion(deployment, output, 0n), dai)
  const [simulatedOut, gasOut] = await Promise.all([
    outOf(daiAfter(SIMULATION_TIP)),
    daiForGas > 0n ? quoteGasShare(client, deployment, output, daiForGas) : undefined,
  ])
  const route = compileSwappedPayout(deployment, {
    recipient,
    output,
    minOut: stablecoinPayoutMinOut(simulatedOut),
    payoutDai: daiAfter(SIMULATION_TIP),
    gas: gasOut === undefined ? undefined : { dai: daiForGas, minOut: gasShareMinOut(gasOut) },
  })
  const tip = await routeTip(client, eth, PAR_TIP_TOKEN, () =>
    simulateExecutorRoute(
      client,
      { executor: deployment.executor.address as Address },
      { portal: deployment.portal, token: deployment.token },
      // The payload holds the fee's transfer to the fee jar ahead of the route's.
      { ...route, transfers: [{ amount: fee, recipient: deployment.feeJar }, ...route.transfers] },
      { executed: args.amount - args.proverTip, relayerTip: SIMULATION_TIP },
    ),
  )
  const left = daiAfter(tip.relayerTip)
  const amountOut = left > 0n ? await outOf(left) : undefined
  if (gasOut !== undefined) return { tip, amountOut: amountOut ?? 0n, gasOut }
  return { tip, ...(amountOut === undefined ? {} : { amountOut }) }
}

/** What a swapped payout's payload names, read back on a device that did not make it. */
export interface SwappedExecutorPayoutRoute extends ExecutorPayoutRoute {
  output: ExecutorPayoutOutput
  /** In `output`'s units; 0 for DAI. */
  minOut: bigint
  /** The gas share, and the adapter whose WETH unwrap pays it. */
  gas?: ExecutorGasShare & { wethAdapter: Address }
}

/**
 * The swapped payout a payload runs on the `executed` DAI the executor gets: the protocol fee to
 * `feeJar`, then the payout's conversion, its gas share, or both, to one recipient. Anything else
 * reads as none.
 */
export function decodeSwappedExecutorPayout(
  payload: MultiStepPayload,
  feeJar: Address | undefined,
  executed: bigint,
): SwappedExecutorPayoutRoute | undefined {
  const [fee, paid, ...others] = payload.transfers
  if (!fee || !feeJar || !isAddressEqual(getAddress(fee.recipient), feeJar) || others.length > 0) {
    return undefined
  }
  const steps = [...payload.steps]
  // The gas share takes the last three steps, and the payout is then a transfer of its own.
  const gasSteps = paid ? steps.splice(-3) : []
  const [convert, ...extra] = steps
  if (extra.length > 0) return undefined
  const conversion = convert && decodeStableConversion(convert.data)
  if (convert && !conversion) return undefined
  if (!paid) return conversion && { ...payoutOf(conversion), fee: fee.amount }

  const [sell, ...toEth] = gasSteps
  const eth = decodeUsdcToEth(toEth)
  if (!sell || !eth || decodeStableConversion(sell.data)?.to !== "USDC") return undefined
  const payout = conversion
    ? payoutOf(conversion)
    : { recipient: getAddress(paid.recipient), output: "DAI" as const, minOut: 0n }
  if (!isAddressEqual(payout.recipient, eth.recipient)) return undefined
  const dai = executed - payload.relayerTip - fee.amount - paid.amount
  return {
    ...payout,
    fee: fee.amount,
    gas: { dai, minOut: eth.minOut, wethAdapter: eth.wethAdapter },
  }
}

const payoutOf = ({ to: output, minOut, recipient }: StableConversion) => ({
  output,
  minOut,
  recipient,
})

/** The DAI left for the payout itself, after the tips, the fee and the gas share. */
function payoutDai(args: {
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  fee: bigint
  daiForGas: bigint
}): bigint {
  return args.amount - args.proverTip - args.relayerTip - args.fee - args.daiForGas
}

/**
 * The step that buys the gas share's USDC. Two lanes cannot start at one adapter, so a payout that
 * takes the PSM leaves the gas share Curve.
 */
function gasConversion(
  deployment: ExecutorRouteDeployment,
  output: ExecutorPayoutOutput,
  minOut: bigint,
) {
  return output === "USDC"
    ? curveConversion(deployment, "USDC", minOut)
    : psmConversion(deployment, minOut)
}

/** The ETH a gas share of `dai` buys now, wei. */
async function quoteGasShare(
  client: QuoteClient,
  deployment: ExecutorRouteDeployment,
  output: ExecutorPayoutOutput,
  dai: bigint,
): Promise<bigint> {
  const usdc = await quoteStep(client, gasConversion(deployment, output, 0n), dai)
  return quoteStep(client, usdcToEthSteps(deployment, 0n).swap, usdc)
}

/**
 * The route: the payout's lane, then the gas share's. The ETH is paid last, so no other lane's
 * funds sit on an adapter when the recipient gets control. The payout is then the fixed lane, and
 * the gas share the remainder.
 */
function compileSwappedPayout(
  deployment: ExecutorRouteDeployment,
  terms: {
    recipient: Address
    output: ExecutorPayoutOutput
    minOut: bigint
    /** What the payout's lane gets. */
    payoutDai: bigint
    gas?: ExecutorGasShare
  },
): CompiledRoute {
  const { recipient, output, gas } = terms
  const pay: BuildLane = (lane) =>
    output === "DAI"
      ? lane.to(recipient)
      : lane.step(stableConversion(deployment, output, terms.minOut)).to(recipient)
  const route = withdrawalRoute<Address>({ token: deployment.token })
  if (!gas) return route.remainder(pay)
  const usdcMinOut = stableConversionMinOut({
    amount: gas.dai,
    proverTip: 0n,
    fee: 0n,
    relayerTip: 0n,
  })
  const { swap, unwrap } = usdcToEthSteps(deployment, gas.minOut)
  return route
    .fixed(terms.payoutDai, pay)
    .remainder((lane) =>
      lane
        .step(gasConversion(deployment, output, usdcMinOut))
        .step(swap)
        .step(unwrap)
        .to(recipient),
    )
}
