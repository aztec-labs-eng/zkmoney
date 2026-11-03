/**
 * Prices a vault move: the one relayer tip its release pays, in the withdrawn token, and the `minOut`
 * its vault step is proved with. A release cannot be simulated before its proof lands, so the tip
 * prices a plain release's measured gas plus the route, simulated as the portal calls the executor.
 */
import { MultiStepExecutorAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  encodeMultiStepPayload,
  type MultiStepPayload,
} from "@oxide/l1-contracts/multi_step/index.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import {
  bytesToHex,
  encodeFunctionData,
  erc4626Abi,
  keccak256,
  numberToHex,
  slice,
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
import type { VaultRouteDeployment } from "./vaultDeployment.js"
import { vaultMoveRoute, vaultMoveSource, type VaultMoveDirection } from "./vaultRoute.js"

const BPS = 10_000n

/**
 * The default `minOut` buffer moving in. Shares per asset fall as the share price rises while the
 * proof waits; 0.1% covers a week of yield at 5% a year, not a jump in the price.
 */
export const VAULT_MOVE_IN_BUFFER_BPS = 10n

/** The default buffer moving out: assets per share do not fall, so the current rate holds. */
export const VAULT_MOVE_OUT_BUFFER_BPS = 0n

/**
 * A plain DAI release, as measured on the sandbox. It bounds the portal's part of a move's release;
 * the plain executor's own transfers in it are margin.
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
  /** The burn, in the withdrawn token: DAI moving in, shares moving out. */
  amount: bigint
  proverTip: bigint
  /** What the route takes into the vault step: the amount less both tips. */
  routed: bigint
  /** What the vault step returns at the current rate: shares moving in, its asset moving out. */
  expectedOut: bigint
  minOut: bigint
  /** Gas the simulated route used, within `gasUsed`. */
  routeGas: bigint
}

/** The amount leaves nothing for the route once the tips are paid. */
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
  args: {
    direction: VaultMoveDirection
    amount: bigint
    proverTip?: bigint
    /** Below the current rate, in basis points. Defaults by direction. */
    bufferBps?: bigint
    eth: EthUsdSource
  },
): Promise<VaultMoveQuote> {
  const { direction, amount, proverTip = 0n } = args
  const bufferBps =
    args.bufferBps ?? (direction === "in" ? VAULT_MOVE_IN_BUFFER_BPS : VAULT_MOVE_OUT_BUFFER_BPS)
  const executed = amount - proverTip
  if (executed <= 0n) throw new VaultTipExceedsAmountError(amount, proverTip)
  // The relayer prices a share tip at the vault's rate.
  const token: TipTokenPrice =
    direction === "in" ? PAR_TIP_TOKEN : { kind: "vaultShare", vault: deployment.vault.address }
  const [block, feeValues, prices, routeGas] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    estimateL1OperationFeeValues(client),
    readTipPrices(client, { eth: args.eth, token }),
    simulateRouteGas(client, deployment, direction, executed),
  ])
  const gasUsed = RELEASE_GAS_WITHOUT_ROUTE + routeGas
  // The relayer covers the two gas-cost words of the executor call, as oxide's quote does.
  const minPayout = tipQuote(prices, {
    gasToCover: gasUsed + 2n * UINT256_EXTRA_CALLDATA_GAS,
    block,
    feeValues,
  })
  const relayerTip = withTipMargin(minPayout)
  const routed = executed - relayerTip
  if (routed <= 0n) throw new VaultTipExceedsAmountError(amount, proverTip + relayerTip)
  const { max, expectedOut } = await readVaultTerms(client, deployment, direction, routed)
  if (routed > max) throw new VaultCapacityError(routed, max)
  return {
    direction,
    amount,
    proverTip,
    routed,
    expectedOut,
    minOut: bufferedMinOut(expectedOut, bufferBps),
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

/** `expectedOut` less `bufferBps`, rounded down. */
export function bufferedMinOut(expectedOut: bigint, bufferBps: bigint): bigint {
  if (bufferBps < 0n || bufferBps >= BPS) throw new RangeError(`buffer ${bufferBps} bps`)
  return (expectedOut * (BPS - bufferBps)) / BPS
}

/**
 * What the vault takes now and returns for `routed`. A redeem is bounded by the position portal's
 * `maxRedeem`: the portal holds every share a move can withdraw, so only the vault's liquidity limits it.
 */
async function readVaultTerms(
  client: Pick<PublicClient, "readContract">,
  deployment: VaultRouteDeployment,
  direction: VaultMoveDirection,
  routed: bigint,
): Promise<{ max: bigint; expectedOut: bigint }> {
  const vault = deployment.vault.address
  const [max, expectedOut] = await Promise.all(
    direction === "in"
      ? [
          client.readContract({
            address: vault,
            abi: erc4626Abi,
            functionName: "maxDeposit",
            args: [deployment.portalDepositAdapter],
          }),
          client.readContract({
            address: vault,
            abi: erc4626Abi,
            functionName: "convertToShares",
            args: [routed],
          }),
        ]
      : [
          client.readContract({
            address: vault,
            abi: erc4626Abi,
            functionName: "maxRedeem",
            args: [deployment.position.portal],
          }),
          client.readContract({
            address: vault,
            abi: erc4626Abi,
            functionName: "convertToAssets",
            args: [routed],
          }),
        ],
  )
  return { max, expectedOut }
}

/**
 * The gas of the route alone: the source portal's `execute` call on the executor, funded with what
 * the portal pays it by state override.
 */
async function simulateRouteGas(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  deployment: VaultRouteDeployment,
  direction: VaultMoveDirection,
  executed: bigint,
): Promise<bigint> {
  const source = vaultMoveSource(deployment, direction)
  const payload: MultiStepPayload = {
    relayerTip: SIMULATION_TIP,
    recoveryCommitment: SIMULATION_COMMITMENT,
    ...vaultMoveRoute(deployment, {
      direction,
      minOut: 1n,
      recipientCommitment: SIMULATION_COMMITMENT,
    }),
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
  if (call.status === "failure") throw new VaultRouteSimulationError(call.error.message)
  return call.gasUsed - TX_INTRINSIC_GAS
}
