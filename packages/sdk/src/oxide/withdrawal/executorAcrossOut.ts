/**
 * A withdrawal to another chain on the deployment's `MultiStepExecutor`, from DAI or WETH to any
 * token Across lands there: the release pays the protocol fee to the fee jar, converts the rest into
 * the token Across takes on L1 and deposits it on Across, in one L1 transaction. ETH lands as native
 * ETH on a chain of {@link ACROSS_ETH_OUTPUTS}; USDC and USDT land on oxide's Across table. An
 * unfilled deposit refunds its input on L1 to `refundTo`. A release that reverts, as a conversion
 * under its floor does, leaves the burn for the recovery account to `recover`.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WalletError } from "@obsidion/core/errors"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import { ACROSS_FILL_DEADLINE_OFFSET } from "@obsidion/app-client/quotes/providers/across.js"
import {
  fetchAcrossLimits,
  fetchAcrossSuggestedFees,
} from "@obsidion/app-client/quotes/providers/across_api.js"
import {
  adapters,
  decodeMultiStepPayload,
  withdrawalRoute,
  type CompiledRoute,
  type MultiStepPayload,
  type Step,
} from "@obsidion/l1-contracts/multi_step/index.js"
import { MAINNET_USDC, MAINNET_USDT, MAINNET_WETH } from "@obsidion/l1-contracts/deposit_tokens.js"
import {
  AcrossAdapterAbi,
  MakerPsmAdapterAbi,
  UniswapV3AdapterAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import { decodeFunctionData, getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import { acrossBridgeRoute } from "../escrow/acrossBridgeOnWithdraw.js"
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
import { ethUsdFeedOf, PAR_TIP_TOKEN, type EthUsdSource } from "../tip/tipQuote.js"
import { ETH_SWAP_BUFFER_BPS } from "./executorSwap.js"
import { stableConversionMinOut } from "./executorBridgeOut.js"
import type { ExecutorRouteDeployment, ExecutorUnwrap } from "./executorUnwrap.js"
import { withdrawalRecoveryChunks } from "./plainWithdrawal.js"

/** What a burn pays the executor: Wallet's DAI, or an investing asset's WETH. */
export type AcrossOutSource = "DAI" | "WETH"

/** What a withdrawal to another chain lands there. */
export type AcrossOutToken = "USDC" | "USDT" | "ETH"

export const ACROSS_OUT_TOKENS: readonly AcrossOutToken[] = ["USDC", "USDT", "ETH"]

/** The executor's adapters a route from `source` to `token` calls. */
export function executorAcrossOutAdapters(
  source: AcrossOutSource,
  token: AcrossOutToken,
): readonly string[] {
  if (source === "WETH") return token === "ETH" ? ["across"] : ["uniswapV3", "across"]
  if (token === "ETH") return ["makerPsm", "uniswapV3", "across"]
  return token === "USDC" ? ["makerPsm", "across"] : ["curve", "across"]
}

/**
 * Wrapped ether on each chain whose gas coin is ETH, by chain id: the deposit's output token. Across
 * unwraps it and pays ETH to a recipient with no code, and the WETH to a contract.
 */
export const ACROSS_ETH_OUTPUTS: Readonly<Record<number, Address>> = {
  10: "0x4200000000000000000000000000000000000006",
  480: "0x4200000000000000000000000000000000000006",
  4326: "0x4200000000000000000000000000000000000006",
  4663: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
  8453: "0x4200000000000000000000000000000000000006",
  42161: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
}

/** Covers a rise in Across's gas cost between the quote and the release. */
const ACROSS_GAS_FEE_MARGIN = 2n

/** The Uniswap V3 pools a route swaps WETH and USDC or USDT through: 0.05%. */
const UNISWAP_POOL_FEE = 500

const USDC = MAINNET_USDC.toString() as Address
const USDT = MAINNET_USDT.toString() as Address
const WETH = MAINNET_WETH.toString() as Address

/** The deposit Across makes for `token` to `chainId`: its L1 input and the output there. */
export interface AcrossOutRoute {
  inputToken: Address
  inputDecimals: number
  outputToken: Address
  outputDecimals: number
}

/** Where Across lands `token` on `chainId`; undefined where it has no route. */
export function acrossOutRoute(token: string, chainId: number): AcrossOutRoute | undefined {
  if (token === "ETH") {
    const output = ACROSS_ETH_OUTPUTS[chainId]
    return output
      ? { inputToken: WETH, inputDecimals: 18, outputToken: getAddress(output), outputDecimals: 18 }
      : undefined
  }
  if (token !== "USDC" && token !== "USDT") return undefined
  const route = acrossBridgeRoute(token, chainId)
  return route
    ? {
        inputToken: route.acrossInputToken.toString() as Address,
        inputDecimals: 6,
        outputToken: route.acrossOutputToken.toString() as Address,
        outputDecimals: route.acrossOutputTokenDecimals,
      }
    : undefined
}

/** Where a withdrawal lands, and what each part of the route keeps or must return. */
export interface ExecutorAcrossOutTerms {
  source: AcrossOutSource
  token: AcrossOutToken
  chainId: number
  /** Where Across lands the output on `chainId`. */
  recipient: Address
  /** Input-token units Across keeps: its percentage fee and its gas fee, with margin. */
  acrossFee: bigint
  /** Input-token units the conversion returns at least; unread when no conversion runs. */
  conversionMinOut: bigint
  /** USDC the PSM returns at least, when DAI swaps through USDC to WETH. */
  usdcMinOut?: bigint
  /** Who Across refunds the input to on L1 when no relayer fills the deposit. */
  refundTo: Address
}

export interface ExecutorAcrossOutArgs extends ExecutorAcrossOutTerms {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  /** The release's tip, in the source token. */
  relayerTip: bigint
  /** The protocol fee the fee jar takes, in the source token. */
  fee: bigint
  /** Who may take the burn back with `MultiStepExecutor.recover`. */
  recovery: { salt: Fr; account: Address }
  /** What the salt derives from; the burn's memo carries it. */
  nonce: Hex
}

/**
 * The burn to the executor that converts and deposits the rest to Across. Throws
 * `move.routeTooLong` when its recovery data takes more than a sponsored withdrawal's budget.
 */
export function buildExecutorAcrossOut(
  deployment: ExecutorRouteDeployment,
  args: ExecutorAcrossOutArgs,
): ExecutorUnwrap {
  if (BigInt(args.refundTo) === 0n || BigInt(args.recovery.account) === 0n) {
    throw new Error("buildExecutorAcrossOut: the refund and recovery addresses must be nonzero")
  }
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor.address),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    feePoolCut: { amount: args.fee, beneficiary: EthAddress.fromString(deployment.feeJar) },
    compiledRoute: compileExecutorAcrossOut(deployment, args),
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    recoveryMemo: encodeWithdrawalMemo({ executorBridge: { nonce: args.nonce } }),
  })
  const chunks = withdrawalRecoveryChunks(operation)
  if (chunks > MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "move.routeTooLong",
      `the bridge-out's recovery data takes ${chunks} chunks, over ${MOVE_RECOVERY_CHUNKS}`,
    )
  }
  return { operation, payload: decodeMultiStepPayload(operation.userPayload) }
}

/** What a withdrawal of `amount` to another chain pays the relayer, the conversion and Across. */
export interface ExecutorAcrossOutQuote {
  tip: Awaited<ReturnType<typeof routeTip>>
  /** Input-token units Across keeps. */
  acrossFee: bigint
  /** {@link acrossFee} in the source token, at the quote's rate. */
  acrossFeeSource: bigint
  /** The floors the burn carries, in input-token units and USDC. */
  conversionMinOut: bigint
  usdcMinOut?: bigint
  /** Across's own estimate of its fill after the release, seconds. */
  fillSeconds: number
  /** What the recipient gets at the current prices, in output units. Absent when the fees leave nothing. */
  amountOut?: bigint
  /** What the recipient gets at the floors, in output units. */
  minReceived?: bigint
}

/** Where a simulated route sends and refunds what it deposits; only nonzero matters. */
const SIMULATION_ADDRESS: Address = `0x${"0b".repeat(20)}`

/** The release tip the simulation pays: nonzero, so the measured gas counts the tip's transfer. */
const SIMULATION_TIP = 1n

/**
 * Prices a withdrawal of `amount` of `source` to `token` on `chainId`: the conversion at the
 * current prices, Across's fee on what it returns, then the release's tip by simulating the route
 * at the floors the burn will carry. Throws `withdraw.bridgeOutOfRange` when the deposit is outside
 * what Across takes, with `data.least` or `data.most` the burn that fits, `bridge.quoteFailed`
 * when Across has no route, and `move.routeUnread` when a read fails or the simulation reverts.
 */
export async function quoteExecutorAcrossOut(
  client: QuoteClient,
  eth: EthUsdSource,
  deployment: ExecutorRouteDeployment,
  args: {
    source: AcrossOutSource
    token: AcrossOutToken
    chainId: number
    amount: bigint
    proverTip: bigint
    fee: bigint
    acrossApiUrl?: string
  },
): Promise<ExecutorAcrossOutQuote> {
  const route = acrossOutRoute(args.token, args.chainId)
  if (!route) {
    throw new WalletError(
      "bridge.quoteFailed",
      `Across has no ${args.token} route to ${args.chainId}`,
    )
  }
  const across = {
    inputToken: acrossInput(deployment, args, route),
    outputToken: route.outputToken,
    destinationChainId: args.chainId,
  }
  const api = { baseUrl: args.acrossApiUrl }
  const limits = await fetchAcrossLimits(across, api)
  if (!limits) {
    throw new WalletError(
      "bridge.quoteFailed",
      `Across has no ${args.token} route to ${args.chainId}`,
    )
  }
  const steps = conversionSteps(deployment, args.source, args.token, { usdc: 0n, last: 0n })
  /** What the conversion returns for `routed` of the source, in input-token units. */
  const convert = async (routed: bigint) => {
    let held = routed
    for (const step of steps) held = held > 0n ? await quoteStep(client, step, held) : 0n
    return held
  }
  const executed = args.amount - args.proverTip
  // Across's percentage fee is priced on the deposit before the release's tip, a little more than
  // it gets, so the fee covers it. A deposit under Across's least is priced at the least, and
  // refused below with what it takes.
  const before = await convert(executed > args.fee ? executed - args.fee : 0n)
  const fees = await fetchAcrossSuggestedFees(
    { ...across, amount: before > limits.minDeposit ? before : limits.minDeposit },
    api,
  )
  if (!fees) {
    throw new WalletError(
      "bridge.quoteFailed",
      `Across has no ${args.token} route to ${args.chainId}`,
    )
  }
  const acrossFee =
    fees.totalRelayFee - fees.relayerGasFee + ACROSS_GAS_FEE_MARGIN * fees.relayerGasFee
  const floors = await routeFloors(client, args, steps, SIMULATION_TIP)
  const compiled = compileExecutorAcrossOut(deployment, {
    source: args.source,
    token: args.token,
    chainId: args.chainId,
    recipient: SIMULATION_ADDRESS,
    acrossFee,
    conversionMinOut: floors.conversionMinOut,
    ...(floors.usdcMinOut !== undefined && { usdcMinOut: floors.usdcMinOut }),
    refundTo: SIMULATION_ADDRESS,
  })
  // The route's gas does not depend on its amount, so an amount the fees would swallow is priced
  // on one they leave some of, and reads as fees that leave nothing.
  const least = args.fee + SIMULATION_TIP + 1n
  const tipToken =
    args.source === "WETH"
      ? ({ kind: "feed", feed: ethUsdFeedOf(eth), decimals: 18 } as const)
      : PAR_TIP_TOKEN
  const tip = await routeTip(client, eth, tipToken, () =>
    simulateExecutorRoute(
      client,
      { executor: getAddress(deployment.executor.address) },
      deployment,
      // The payload holds the fee's transfer to the fee jar ahead of the route's.
      {
        ...compiled,
        transfers: [{ amount: args.fee, recipient: deployment.feeJar }, ...compiled.transfers],
      },
      { executed: executed > least ? executed : least, relayerTip: SIMULATION_TIP },
    ),
  )
  const spent = args.proverTip + tip.relayerTip + args.fee
  const routed = args.amount - spent
  const quoted = {
    tip,
    acrossFee,
    acrossFeeSource: before > 0n ? (acrossFee * (executed - args.fee)) / before : acrossFee,
    conversionMinOut: 0n,
    fillSeconds: fees.estimatedFillTimeSec,
  }
  if (routed <= 0n) return quoted
  const deposit = await convert(routed)
  const priced = await routeFloors(client, args, steps, tip.relayerTip)
  const result = {
    ...quoted,
    conversionMinOut: priced.conversionMinOut,
    ...(priced.usdcMinOut !== undefined && { usdcMinOut: priced.usdcMinOut }),
  }
  if (deposit <= acrossFee || priced.conversionMinOut <= acrossFee) return result
  /** The burn whose deposit is `input`, at this quote's rate. */
  const burnFor = (input: bigint) => (input * routed + deposit - 1n) / deposit + spent
  if (deposit < fees.minDeposit) {
    throw new WalletError(
      "withdraw.bridgeOutOfRange",
      `deposit ${deposit} under ${fees.minDeposit}`,
      {
        data: { least: burnFor(fees.minDeposit).toString() },
      },
    )
  }
  if (deposit > fees.maxDeposit) {
    throw new WalletError(
      "withdraw.bridgeOutOfRange",
      `deposit ${deposit} over ${fees.maxDeposit}`,
      {
        data: { most: ((fees.maxDeposit * routed) / deposit + spent).toString() },
      },
    )
  }
  const scale = 10n ** BigInt(route.outputDecimals - route.inputDecimals)
  return {
    ...result,
    amountOut: (deposit - acrossFee) * scale,
    minReceived: (priced.conversionMinOut - acrossFee) * scale,
  }
}

/** The floors a burn whose release tips `relayerTip` carries: the conversion's, and the PSM's on the way to WETH. */
async function routeFloors(
  client: QuoteClient,
  args: {
    source: AcrossOutSource
    token: AcrossOutToken
    amount: bigint
    proverTip: bigint
    fee: bigint
  },
  steps: readonly Step[],
  relayerTip: bigint,
): Promise<{ conversionMinOut: bigint; usdcMinOut?: bigint }> {
  const routed = args.amount - args.proverTip - args.fee - relayerTip
  if (routed <= 0n) return { conversionMinOut: 0n }
  // With no conversion, the deposit is what the release routes.
  if (steps.length === 0) return { conversionMinOut: routed }
  if (args.source === "DAI") {
    const usdcMinOut = stableConversionMinOut({ ...args, relayerTip })
    if (args.token !== "ETH") return { conversionMinOut: usdcMinOut }
    const [buy, swap] = steps
    const weth = await quoteStep(client, swap!, await quoteStep(client, buy!, routed))
    return { usdcMinOut, conversionMinOut: bufferedMinOut(weth, ETH_SWAP_BUFFER_BPS) }
  }
  const out = await quoteStep(client, steps[0]!, routed)
  return { conversionMinOut: bufferedMinOut(out, ETH_SWAP_BUFFER_BPS) }
}

/** The steps that turn `source` into the token Across takes for `token`, at the given floors. */
function conversionSteps(
  { executor, token: sourceToken }: ExecutorRouteDeployment,
  source: AcrossOutSource,
  token: AcrossOutToken,
  floors: { usdc: bigint; last: bigint },
): Step[] {
  const { makerPsm, uniswapV3, curve } = adapters({
    chainId: 1n,
    configs: {
      makerPsm: { address: optionalAdapter(executor, "makerPsm") },
      uniswapV3: { address: optionalAdapter(executor, "uniswapV3") },
      curve: { address: optionalAdapter(executor, "curve") },
    },
  })
  const psm = (minOut: bigint) =>
    makerPsm.buyGem({
      psm: { address: getAddress(PSM_MAINNET.litePsm), stable: sourceToken, gem: USDC },
      minOut,
    })
  if (source === "WETH") {
    if (token === "ETH") return []
    return [
      uniswapV3.exactIn({
        path: {
          tokenIn: getAddress(sourceToken),
          hops: [{ fee: UNISWAP_POOL_FEE, tokenOut: token === "USDC" ? USDC : USDT }],
        },
        minOut: floors.last,
      }),
    ]
  }
  if (token === "USDC") return [psm(floors.last)]
  if (token === "USDT") {
    return [
      curve.exchange({
        pool: { address: THREE_POOL_MAINNET, coins: [sourceToken, USDC, USDT] },
        from: sourceToken,
        to: USDT,
        minOut: floors.last,
      }),
    ]
  }
  return [
    psm(floors.usdc),
    uniswapV3.exactIn({
      path: { tokenIn: USDC, hops: [{ fee: UNISWAP_POOL_FEE, tokenOut: WETH }] },
      minOut: floors.last,
    }),
  ]
}

/** What Across takes: WETH deposited as is is the deployment's own token, a swap's output mainnet's. */
function acrossInput(
  deployment: Pick<ExecutorRouteDeployment, "token">,
  terms: { source: AcrossOutSource; token: AcrossOutToken },
  route: AcrossOutRoute,
): Address {
  return terms.source === "WETH" && terms.token === "ETH"
    ? getAddress(deployment.token)
    : route.inputToken
}

/** Curve's DAI–USDC–USDT pool, which a withdrawal of DAI to USDT swaps through. */
const THREE_POOL_MAINNET: Address = "0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7"

/** An adapter the executor may lack: a route that needs it refuses when it builds. */
function optionalAdapter(executor: ExecutorRouteDeployment["executor"], kind: string): Address {
  return (executor.adapters[kind] ?? `0x${"00".repeat(20)}`) as Address
}

/** The route the remainder runs: the conversion, then the deposit to Across for the recipient. */
function compileExecutorAcrossOut(
  deployment: ExecutorRouteDeployment,
  terms: ExecutorAcrossOutTerms,
): CompiledRoute {
  const route = acrossOutRoute(terms.token, terms.chainId)
  if (!route) {
    throw new WalletError(
      "config.invalid",
      `Across has no ${terms.token} route to ${terms.chainId}`,
    )
  }
  for (const kind of executorAcrossOutAdapters(terms.source, terms.token)) {
    executorAdapter(deployment.executor, kind)
  }
  const { across } = adapters({
    chainId: 1n,
    configs: { across: { address: executorAdapter(deployment.executor, "across") } },
  })
  const steps = conversionSteps(deployment, terms.source, terms.token, {
    usdc: terms.usdcMinOut ?? 0n,
    last: terms.conversionMinOut,
  })
  const deposit = across.deposit({
    inputToken: acrossInput(deployment, terms, route),
    destinationChainId: BigInt(terms.chainId),
    outputToken: route.outputToken,
    outputDecimals: route.outputDecimals,
    recipient: terms.recipient,
    fee: terms.acrossFee,
    refundTo: terms.refundTo,
    fillDeadlineOffset: ACROSS_FILL_DEADLINE_OFFSET,
  })
  return withdrawalRoute({ token: deployment.token }).remainder((lane) =>
    steps.reduce((at, step) => at.step(step), lane).end(deposit),
  )
}

/** What an executor's withdrawal to another chain names, read back on a device that did not make it. */
export interface ExecutorAcrossOutRoute {
  source: AcrossOutSource
  token: AcrossOutToken
  chainId: number
  recipient: Address
  /** Input-token units Across keeps. */
  acrossFee: bigint
  /** Input-token units the conversion returns at least; absent when no conversion runs. */
  conversionMinOut?: bigint
  /** Output units the recipient gets at the conversion's floor; absent when no conversion runs. */
  minReceived?: bigint
  refundTo: Address
  /** The protocol fee the payload pays the fee jar, in the source token. */
  fee: bigint
}

const CONVERSION_ABI = [...MakerPsmAdapterAbi, ...UniswapV3AdapterAbi] as const

/**
 * The withdrawal a payload runs: at most one transfer, the protocol fee to `feeJar`, then WETH
 * deposited as is, WETH swapped to USDC or USDT, or DAI swapped through USDC to WETH, and one
 * Across deposit of a route {@link acrossOutRoute} has. DAI converted straight to USDC or USDT reads
 * as `decodeExecutorBridgeOut`'s, and anything else as no such withdrawal.
 */
export function decodeExecutorAcrossOut(
  payload: MultiStepPayload,
  feeJar: Address | undefined,
): ExecutorAcrossOutRoute | undefined {
  const deposit = payload.steps.at(-1)
  const conversions = payload.steps.slice(0, -1)
  const [fee, ...others] = payload.transfers
  if (!deposit || conversions.length > 2 || others.length > 0) return undefined
  if (fee && !(feeJar && isAddressEqual(getAddress(fee.recipient), feeJar))) return undefined
  try {
    const call = decodeFunctionData({ abi: AcrossAdapterAbi, data: deposit.data })
    if (call.functionName !== "acrossDeposit") return undefined
    const [args] = call.args
    const input = getAddress(args.inputToken)
    const chainId = Number(args.destinationChainId)
    const eth = ACROSS_ETH_OUTPUTS[chainId]
    // Ether lands as the chain's wrapped ether; USDC and USDT are named by Across's input.
    const token: AcrossOutToken | undefined =
      eth && isAddressEqual(getAddress(args.outputToken), getAddress(eth))
        ? "ETH"
        : isAddressEqual(input, USDC)
        ? "USDC"
        : isAddressEqual(input, USDT)
        ? "USDT"
        : undefined
    const route = token && acrossOutRoute(token, chainId)
    if (!route || !isAddressEqual(getAddress(args.outputToken), route.outputToken)) return undefined
    const calls = conversions.map((step) =>
      decodeFunctionData({ abi: CONVERSION_ABI, data: step.data }),
    )
    const names = calls.map((c) => c.functionName).join(",")
    const source: AcrossOutSource | undefined =
      names === "" && token === "ETH"
        ? "WETH"
        : names === "uniswapV3ExactIn" && token !== "ETH"
        ? "WETH"
        : names === "psmBuyGem,uniswapV3ExactIn" && token === "ETH"
        ? "DAI"
        : undefined
    if (!source) return undefined
    const last = calls.at(-1)
    const floor = last?.functionName === "uniswapV3ExactIn" ? (last.args[2] as bigint) : undefined
    const scale = 10n ** BigInt(route.outputDecimals - route.inputDecimals)
    return {
      source,
      token,
      chainId,
      recipient: getAddress(args.recipient),
      acrossFee: args.fee,
      ...(floor !== undefined && { conversionMinOut: floor }),
      ...(floor !== undefined && floor > args.fee && { minReceived: (floor - args.fee) * scale }),
      refundTo: getAddress(args.depositor),
      fee: fee?.amount ?? 0n,
    }
  } catch {
    return undefined
  }
}
