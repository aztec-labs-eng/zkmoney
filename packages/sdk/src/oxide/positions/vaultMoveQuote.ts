/**
 * Prices a vault move: the one relayer tip its release pays, in the withdrawn token, and the `minOut`
 * its vault step is proved with. A release cannot be simulated before its proof lands, so the tip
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
import type { BoundConversion, ConversionQuote } from "./vaultConversion.js"
import { shareReader, type VaultRouteDeployment } from "./vaultDeployment.js"
import {
  VAULT_MOVE_FEE,
  assertVaultMoveFits,
  vaultMoveEnds,
  vaultMoveRoute,
  type VaultMoveDirection,
} from "./vaultRoute.js"

const BPS = 10_000n

/**
 * The default `minOut` buffer. Moving in, shares per asset fall as the share price rises while the
 * proof waits; 0.1% covers a week of yield at 5% a year, not a jump in the price. Moving out,
 * assets per share do not fall, so the current rate holds.
 */
export const VAULT_MOVE_BUFFER_BPS: Record<VaultMoveDirection, bigint> = { in: 10n, out: 0n }

/**
 * A plain release of Main's token, as measured on the sandbox. It bounds the portal's part of a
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

export interface VaultMoveQuote extends RelayerTipEstimate {
  direction: VaultMoveDirection
  /** The burn, in the withdrawn token: Main's moving in, shares moving out. */
  amount: bigint
  proverTip: bigint
  /** What the route keeps: the amount less both tips and Main's fee. */
  routed: bigint
  /** What the conversion takes, in the token it converts. */
  conversionFee: bigint
  /** What the conversion returns: the vault's asset moving in, Main's token moving out. */
  conversionOut: bigint
  conversionMinOut: bigint
  /** What the vault step returns at the current rate: shares moving in, its asset moving out. */
  expectedOut: bigint
  minOut: bigint
  /** Gas the simulated route used, within `gasUsed`. */
  routeGas: bigint
}

/** The amount leaves nothing for the route once the prover tip is paid. */
export class VaultTipExceedsAmountError extends RangeError {
  constructor(readonly amount: bigint, readonly tips: bigint) {
    super(`vault move: the tips ${tips} leave nothing of the ${amount} withdrawn`)
    this.name = "VaultTipExceedsAmountError"
  }
}

/** The vault takes less than the move routes into it now. */
export class VaultCapacityError extends RangeError {
  constructor(readonly routed: bigint, readonly max: bigint) {
    super(`vault move: the vault takes at most ${max} now, not ${routed}`)
    this.name = "VaultCapacityError"
  }
}

export class VaultRouteSimulationError extends Error {
  constructor(readonly reason: string) {
    super(`vault move: the route reverts: ${reason}`)
    this.name = "VaultRouteSimulationError"
  }
}

type QuoteClient = Pick<
  PublicClient,
  "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract"
>

export async function quoteVaultMove(
  client: QuoteClient,
  deployment: VaultRouteDeployment,
  conversion: BoundConversion,
  args: {
    direction: VaultMoveDirection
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
): Promise<VaultMoveQuote> {
  const { direction, proverTip = 0n, tipsOnTop = false } = args
  const bufferBps = args.bufferBps ?? VAULT_MOVE_BUFFER_BPS[direction]
  const executed = tipsOnTop ? args.amount : args.amount - proverTip
  if (executed <= 0n) throw new VaultTipExceedsAmountError(args.amount, proverTip)
  assertVaultMoveFits(deployment, conversion, direction)
  const token = direction === "in" ? PAR_TIP_TOKEN : await shareTipPrice(client, deployment)
  const [block, feeValues, prices, routeGas] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: args.eth, token }),
    // The simulated route is what decides whether the vault takes the move: Morpho's Vaults V2
    // answer 0 to every `max*` read. A vault's limits only name why a route reverts.
    simulateRouteGas(client, deployment, conversion, direction, executed).catch(
      async (error: unknown) => {
        if (!(error instanceof VaultRouteSimulationError)) throw error
        const { max, taken } = await readVaultTerms(
          client,
          deployment,
          conversion,
          direction,
          executed,
          bufferBps,
        )
        throw taken > max ? new VaultCapacityError(taken, max) : error
      },
    ),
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
    ? args.amount + proverTip + relayerTip + VAULT_MOVE_FEE.amount
    : args.amount
  const routed = checkedMultiStepRemainder({
    amount,
    proverTip,
    relayerTip,
    fee: VAULT_MOVE_FEE.amount,
    fixed: [],
  })
  const terms = await readVaultTerms(client, deployment, conversion, direction, routed, bufferBps)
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
 * How a move out prices its tip in the position's token: a vault share at the vault's rate, as the
 * relayer does, and a token at its feed. The relayer values a token at one USD, so it takes a
 * feed-priced tip only while it relays at a loss.
 */
export async function shareTipPrice(
  client: Pick<PublicClient, "readContract">,
  deployment: VaultRouteDeployment,
): Promise<TipTokenPrice> {
  const { vault, priceFeed } = deployment
  if (deployment.kind === "vault") return { kind: "vaultShare", vault: vault.address }
  if (!priceFeed) return PAR_TIP_TOKEN
  const decimals = await client.readContract({
    address: vault.address,
    abi: erc20Abi,
    functionName: "decimals",
  })
  return { kind: "feed", feed: priceFeed, decimals }
}

/** `expectedOut` less `bufferBps`, rounded down. */
export function bufferedMinOut(expectedOut: bigint, bufferBps: bigint): bigint {
  if (bufferBps < 0n || bufferBps >= BPS) throw new RangeError(`buffer ${bufferBps} bps`)
  return (expectedOut * (BPS - bufferBps)) / BPS
}

/** What a vault takes and gives back now, in its asset and its shares. */
export interface VaultLimits {
  /** For a deposit by the portal-deposit adapter, in the asset. */
  maxDeposit: bigint
  /** For a redeem of the position portal's shares, in shares. */
  maxRedeem: bigint
}

/** The vault's limits for a move's vault step. */
export async function readVaultLimits(
  client: Pick<PublicClient, "readContract">,
  deployment: VaultRouteDeployment,
): Promise<VaultLimits> {
  const vault = shareReader(client, deployment)
  const [maxDeposit, maxRedeem] = await Promise.all([
    vault.maxDeposit(deployment.portalDepositAdapter),
    vault.maxRedeem(deployment.position.portal),
  ])
  return { maxDeposit, maxRedeem }
}

interface VaultTerms {
  /** The most the vault step takes now, as the vault reports it. */
  max: bigint
  /** What the vault step takes of the routed amount. */
  taken: bigint
  /** What the vault step returns for it at the current rate. */
  expectedOut: bigint
  minOut: bigint
  conversion: ConversionQuote
}

/**
 * The vault step's terms for `routed`. The conversion runs before the vault step moving in, after
 * it moving out, and the step after it is floored on its `minOut`.
 */
async function readVaultTerms(
  client: Pick<PublicClient, "readContract">,
  deployment: VaultRouteDeployment,
  conversion: BoundConversion,
  direction: VaultMoveDirection,
  routed: bigint,
  bufferBps: bigint,
): Promise<VaultTerms> {
  const vault = shareReader(client, deployment)
  const terms = {
    async in() {
      const converted = await conversion.quote("in", routed)
      const [max, expectedOut, floor] = await Promise.all([
        vault.maxDeposit(deployment.portalDepositAdapter),
        vault.convertToShares(converted.out),
        vault.convertToShares(converted.minOut),
      ])
      const minOut = bufferedMinOut(floor, bufferBps)
      return { max, taken: converted.out, expectedOut, minOut, conversion: converted }
    },
    async out() {
      const [max, expectedOut] = await Promise.all([
        vault.maxRedeem(deployment.position.portal),
        vault.convertToAssets(routed),
      ])
      const minOut = bufferedMinOut(expectedOut, bufferBps)
      const converted = await conversion.quote("out", minOut)
      return { max, taken: routed, expectedOut, minOut, conversion: converted }
    },
  }
  return terms[direction]()
}

/**
 * The gas of the route alone: the source portal's `execute` call on the executor, funded with what
 * the portal pays it by state override.
 */
async function simulateRouteGas(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  deployment: VaultRouteDeployment,
  conversion: BoundConversion,
  direction: VaultMoveDirection,
  executed: bigint,
): Promise<bigint> {
  const { source } = vaultMoveEnds(deployment, direction)
  const { route } = vaultMoveRoute(deployment, conversion, {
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
  deployment: Pick<VaultRouteDeployment, "executor">,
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
  if (!call) throw new VaultRouteSimulationError("the simulation returned no call")
  if (call.status === "failure") {
    const { error } = call
    throw new VaultRouteSimulationError(
      error instanceof BaseError ? error.shortMessage : error.message,
    )
  }
  return call.gasUsed - TX_INTRINSIC_GAS
}
