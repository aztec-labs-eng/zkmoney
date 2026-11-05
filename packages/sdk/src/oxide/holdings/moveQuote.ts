/**
 * Prices a move: the one relayer tip its release pays, in the withdrawn token, and the `minOut` its
 * terms step is proved with. A release cannot be simulated before its proof lands, so the tip
 * prices a plain release's measured gas plus the route, simulated as the portal calls the executor.
 */
import { MultiStepExecutorAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  encodeMultiStepPayload,
  type CompiledRoute,
  type MultiStepPayload,
} from "@oxide/l1-contracts/multi_step/index.js"
import { checkedMultiStepRemainder } from "@oxide/oxide-client/executors/multi_step_withdrawal.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import {
  BaseError,
  bytesToHex,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  numberToHex,
  slice,
  type Address,
  type PublicClient,
} from "viem"
import { findBalanceOfSlot, mappingSlot } from "../escrow/swapOnWithdrawSimulator.js"
import type { RelayerTipEstimate } from "../tip/l1OperationQuote.js"
import {
  PAR_TIP_TOKEN,
  readTipPrices,
  tipQuote,
  withTipMargin,
  type EthUsdSource,
  type TipTokenPrice,
} from "../tip/tipQuote.js"
import type { ConversionQuote } from "./conversion.js"
import type { HoldingDeployment, HoldingRoute } from "./holdingDeployment.js"
import {
  MOVE_FEE,
  assertMoveFits,
  moveEnds,
  compileMove,
  type MoveDirection,
} from "./moveRoute.js"

const BPS = 10_000n

/**
 * The default `minOut` buffer. Moving in, a yield holding's shares per asset fall as the share price
 * rises while the proof waits; 0.1% covers a week of yield at 5% a year, not a jump in the price. Moving out,
 * assets per share do not fall, so the current rate holds.
 */
export const MOVE_BUFFER_BPS: Record<MoveDirection, bigint> = { in: 10n, out: 0n }

/**
 * A plain release of the fee token, as measured on the sandbox. It bounds the portal's part of a
 * move's release; the plain executor's own transfers in it are margin.
 */
export const RELEASE_GAS_WITHOUT_ROUTE = 215_000n

/** The simulated `execute` pays it once more than the release does. */
const TX_INTRINSIC_GAS = 21_000n

/** `IExecutor.Flow.Withdrawal`. */
const WITHDRAWAL_FLOW = 0

/** Gas depends on whether the tip transfer writes a nonzero balance, not on the amount. */
const SIMULATION_TIP = 1n
/** The simulation opens neither commitment; both only need to be nonzero and field-sized. */
const SIMULATION_COMMITMENT = `0x00${keccak256(
  new TextEncoder().encode("obsidion.vault-move.simulation"),
).slice(4)}` as const
/** A fresh account, so the tip transfer is priced as a cold, zero-to-nonzero write. */
const SIMULATION_TIP_RECIPIENT = slice(
  keccak256(new TextEncoder().encode("obsidion.vault-move.simulation-tip-recipient")),
  12,
)

export interface MoveQuote extends RelayerTipEstimate {
  direction: MoveDirection
  /** The burn, in the withdrawn token: the base's moving in, the held token moving out. */
  amount: bigint
  proverTip: bigint
  /** What the route keeps: the amount less both tips and the base bridge's fee. */
  routed: bigint
  /** What the conversion takes, in the token it converts. */
  conversionFee: bigint
  /** What the conversion returns: the held asset moving in, the base's token moving out. */
  conversionOut: bigint
  conversionMinOut: bigint
  /** What the terms step returns at the current rate: held tokens moving in, its asset moving out. */
  expectedOut: bigint
  minOut: bigint
  /** Gas the simulated route used, within `gasUsed`. */
  routeGas: bigint
}

/** The amount leaves nothing for the route once the prover tip is paid. */
export class TipExceedsAmountError extends RangeError {
  constructor(readonly amount: bigint, readonly tips: bigint) {
    super(`move: the tips ${tips} leave nothing of the ${amount} withdrawn`)
    this.name = "TipExceedsAmountError"
  }
}

/** The terms step takes less than the move routes into it now. */
export class TermsCapacityError extends RangeError {
  constructor(readonly routed: bigint, readonly max: bigint) {
    super(`move: the terms take at most ${max} now, not ${routed}`)
    this.name = "TermsCapacityError"
  }
}

export class RouteSimulationError extends Error {
  constructor(readonly reason: string) {
    super(`move: the route reverts: ${reason}`)
    this.name = "RouteSimulationError"
  }
}

type QuoteClient = Pick<
  PublicClient,
  "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract"
>

export async function quoteMove(
  client: QuoteClient,
  route: HoldingRoute,
  args: {
    direction: MoveDirection
    amount: bigint
    proverTip?: bigint
    /** Below the current rate, in basis points. Defaults by direction. */
    bufferBps?: bigint
    eth: EthUsdSource
    /**
     * `amount` is what the route gets, and the quote's `amount` adds the tips to it. One read of
     * gas prices prices both, so the route gets `amount` exactly; quoting the gross again would
     * take newer gas prices.
     */
    tipsOnTop?: boolean
  },
): Promise<MoveQuote> {
  const { direction, proverTip = 0n, tipsOnTop = false } = args
  const bufferBps = args.bufferBps ?? MOVE_BUFFER_BPS[direction]
  const executed = tipsOnTop ? args.amount : args.amount - proverTip
  if (executed <= 0n) throw new TipExceedsAmountError(args.amount, proverTip)
  assertMoveFits(route, direction)
  const token = direction === "in" ? PAR_TIP_TOKEN : await heldTipPrice(client, route)
  const [block, feeValues, prices, routeGas] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: args.eth, token }),
    // The simulated route is what decides whether the terms take the move: Morpho's Vaults V2
    // answer 0 to every `max*` read. The terms' limits only name why a route reverts.
    simulateRouteGas(client, route, direction, executed).catch(async (error: unknown) => {
      if (!(error instanceof RouteSimulationError)) throw error
      const { max, taken } = await readMoveTerms(route, direction, executed, bufferBps)
      throw taken > max ? new TermsCapacityError(taken, max) : error
    }),
  ])
  const gasUsed = RELEASE_GAS_WITHOUT_ROUTE + routeGas
  // The relayer covers the two gas-cost words of the executor call, as oxide's quote does.
  const minPayout = tipQuote(prices, {
    gasToCover: gasUsed + 2n * UINT256_EXTRA_CALLDATA_GAS,
    block,
    feeValues,
  })
  const relayerTip = withTipMargin(minPayout)
  const amount = tipsOnTop
    ? args.amount + proverTip + relayerTip + MOVE_FEE.amount
    : args.amount
  const routed = checkedMultiStepRemainder({
    amount,
    proverTip,
    relayerTip,
    fee: MOVE_FEE.amount,
    fixed: [],
  })
  const terms = await readMoveTerms(route, direction, routed, bufferBps)
  return {
    direction,
    amount,
    proverTip,
    routed,
    conversionFee: terms.conversion.fee,
    conversionOut: terms.conversion.out,
    conversionMinOut: terms.conversion.minOut,
    expectedOut: terms.expectedOut,
    minOut: terms.minOut,
    routeGas,
    relayerTip,
    minPayout,
    gasUsed,
    maxFeePerGas: feeValues.maxFeePerGas,
    usdPerEth: prices.usdPerEth,
    baseFee: block.baseFeePerGas ?? 0n,
    priorityFee: feeValues.maxPriorityFeePerGas,
  }
}

/**
 * How a move out prices its tip in the held token: by its terms, as the relayer does, and a spot
 * token at its feed. The relayer values a token at one USD, so it takes a feed-priced tip only
 * while it relays at a loss.
 */
export async function heldTipPrice(
  client: Pick<PublicClient, "readContract">,
  { deployment, terms }: Pick<HoldingRoute, "deployment" | "terms">,
): Promise<TipTokenPrice> {
  if (terms.tipPrice) return terms.tipPrice
  const { held, feed } = deployment
  if (!feed) return PAR_TIP_TOKEN
  const decimals = await client.readContract({
    address: held.token,
    abi: erc20Abi,
    functionName: "decimals",
  })
  return { kind: "feed", feed, decimals }
}

/** `expectedOut` less `bufferBps`, rounded down. */
export function bufferedMinOut(expectedOut: bigint, bufferBps: bigint): bigint {
  if (bufferBps < 0n || bufferBps >= BPS) throw new RangeError(`buffer ${bufferBps} bps`)
  return (expectedOut * (BPS - bufferBps)) / BPS
}

/** What a holding's terms take and give back now, in its asset and its token. */
export interface TermsLimits {
  /** For a deposit by the portal-deposit adapter, in the asset. */
  maxDeposit: bigint
  /** For a redeem of the held portal's tokens, in the held token. */
  maxRedeem: bigint
}

/** The terms' limits for a move's terms step. */
export async function readTermsLimits({
  deployment,
  terms,
}: Pick<HoldingRoute, "deployment" | "terms">): Promise<TermsLimits> {
  const [maxDeposit, maxRedeem] = await Promise.all([
    terms.reader.maxDeposit(deployment.portalDepositAdapter),
    terms.reader.maxRedeem(deployment.held.portal),
  ])
  return { maxDeposit, maxRedeem }
}

interface MoveTerms {
  /** The most the terms step takes now, as the terms report it. */
  max: bigint
  /** What the terms step takes of the routed amount. */
  taken: bigint
  /** What the terms step returns for it at the current rate. */
  expectedOut: bigint
  minOut: bigint
  conversion: ConversionQuote
}

/**
 * The terms step's terms for `routed`. The conversion runs before the terms step moving in, after
 * it moving out, and the step after it is floored on its `minOut`.
 */
async function readMoveTerms(
  { deployment, conversion, terms }: HoldingRoute,
  direction: MoveDirection,
  routed: bigint,
  bufferBps: bigint,
): Promise<MoveTerms> {
  const { reader } = terms
  const read = {
    async in() {
      const converted = await conversion.quote("in", routed)
      const [max, expectedOut, floor] = await Promise.all([
        reader.maxDeposit(deployment.portalDepositAdapter),
        reader.convertToShares(converted.out),
        reader.convertToShares(converted.minOut),
      ])
      const minOut = bufferedMinOut(floor, bufferBps)
      return { max, taken: converted.out, expectedOut, minOut, conversion: converted }
    },
    async out() {
      const [max, expectedOut] = await Promise.all([
        reader.maxRedeem(deployment.held.portal),
        reader.convertToAssets(routed),
      ])
      const minOut = bufferedMinOut(expectedOut, bufferBps)
      const converted = await conversion.quote("out", minOut)
      return { max, taken: routed, expectedOut, minOut, conversion: converted }
    },
  }
  return read[direction]()
}

/**
 * The gas of the route alone: the source portal's `execute` call on the executor, funded with what
 * the portal pays it by state override.
 */
async function simulateRouteGas(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  holding: HoldingRoute,
  direction: MoveDirection,
  executed: bigint,
): Promise<bigint> {
  const { deployment } = holding
  const { source } = moveEnds(deployment, direction)
  const { route } = compileMove(holding, {
    direction,
    minOut: 1n,
    conversionMinOut: 1n,
    recipientCommitment: SIMULATION_COMMITMENT,
  })
  return simulateExecutorRoute(client, deployment, source, route, executed)
}

/** The gas `route` takes on the executor, called by `source.portal` with `executed` of its token. */
export async function simulateExecutorRoute(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  deployment: Pick<HoldingDeployment, "executor">,
  source: { portal: Address; token: Address },
  route: CompiledRoute,
  executed: bigint,
): Promise<bigint> {
  const payload: MultiStepPayload = {
    relayerTip: SIMULATION_TIP,
    recoveryCommitment: SIMULATION_COMMITMENT,
    ...route,
  }
  const balanceOfSlot = await findBalanceOfSlot(client, source.token)
  const [block] = await client.simulateBlocks({
    blocks: [
      {
        stateOverrides: [
          {
            address: source.token,
            stateDiff: [
              {
                slot: mappingSlot(deployment.executor, balanceOfSlot),
                value: numberToHex(executed, { size: 32 }),
              },
            ],
          },
        ],
        calls: [
          {
            account: source.portal,
            to: deployment.executor,
            data: encodeFunctionData({
              abi: MultiStepExecutorAbi,
              functionName: "execute",
              args: [
                WITHDRAWAL_FLOW,
                executed,
                bytesToHex(encodeMultiStepPayload(payload)),
                SIMULATION_TIP_RECIPIENT,
              ],
            }),
          },
        ],
      },
    ],
  })
  const call = block?.calls[0]
  if (!call) throw new RouteSimulationError("the simulation returned no call")
  if (call.status === "failure") {
    const { error } = call
    throw new RouteSimulationError(
      error instanceof BaseError ? error.shortMessage : error.message,
    )
  }
  return call.gasUsed - TX_INTRINSIC_GAS
}
