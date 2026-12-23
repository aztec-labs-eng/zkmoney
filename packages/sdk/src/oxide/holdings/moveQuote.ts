/**
 * Prices a move: the fee its burn pays the fee jar, in the withdrawn token, and the `minOut` its
 * terms step is proved with. The route is simulated as the portal calls the executor, held to its
 * floors.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { MOVE_FEE_USD } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { encodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import type { CompiledRoute, MultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { calculateMultiStepRemainder } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import { encodeExecutorRelayerPayload } from "@obsidion/l1-contracts/executor.js"
import {
  BaseError,
  bytesToHex,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  numberToHex,
  slice,
  zeroAddress,
} from "viem"
import type { Address, PublicClient } from "viem"
import { findBalanceOfSlot, mappingSlot } from "./balanceSlot.js"
import type { ConversionQuote, MoveDirection } from "./conversion.js"
import type { HoldingDeployment, HoldingRoute } from "./holdingDeployment.js"
import { assertMoveFits, compileMove, moveEnds, withMoveFee } from "./moveRoute.js"

const BPS = 10_000n

/**
 * The default `minOut` buffer. Moving in, a vault's shares per asset fall as the share price rises
 * while the proof waits; 0.1% covers a week of yield at 5% a year, not a jump in the price. Moving
 * out, assets per share do not fall, so the current rate holds.
 */
export const MOVE_BUFFER_BPS: Record<MoveDirection, bigint> = { in: 10n, out: 0n }

/** `IExecutor.Flow.Withdrawal`. */
const WITHDRAWAL_FLOW = 0

/** The simulation opens neither commitment; both only need to be nonzero and field-sized. */
export const SIMULATION_COMMITMENT = `0x00${keccak256(
  new TextEncoder().encode("obsidion.vault-move.simulation"),
).slice(4)}` as const
/** Whom the simulated release names for the payload's relayer tip. */
const SIMULATION_TIP_RECIPIENT = slice(
  keccak256(new TextEncoder().encode("obsidion.vault-move.simulation-tip-recipient")),
  12,
)

export interface MoveQuote {
  direction: MoveDirection
  /** The burn, in the withdrawn token: the base's moving in, the vault's shares moving out. */
  amount: bigint
  proverTip: bigint
  /** What the fee jar takes, in the withdrawn token. */
  fee: bigint
  /** What the route keeps: the amount less the prover tip and the fee. */
  routed: bigint
  /** What the conversion takes, in the token it converts. */
  conversionFee: bigint
  /** What the conversion returns: the vault's asset moving in, the base's token moving out. */
  conversionOut: bigint
  conversionMinOut: bigint
  /** What the terms step returns at the current rate: shares moving in, the asset moving out. */
  expectedOut: bigint
  minOut: bigint
}

/** `move.tipsExceedAmount`; its `data.tips` is the tips and fees, in the withdrawn token. */
export function tipsExceedAmount(amount: bigint, tips: bigint): WalletError {
  return new WalletError(
    "move.tipsExceedAmount",
    `the tips ${tips} leave nothing of the ${amount} withdrawn`,
    { data: { tips: tips.toString() } },
  )
}

export type QuoteClient = Pick<PublicClient, "getBlock" | "simulateBlocks" | "readContract">

/**
 * Quotes a move of `amount`. Throws `config.invalid` for a deployment without a fee jar,
 * `move.tipsExceedAmount` when the prover tip and the fee leave nothing, `move.routeTooLong` when
 * the route cannot fit `recoveryMemo`, and `move.routeUnread` when a read fails or the simulated
 * route reverts.
 */
export async function quoteMove(
  client: QuoteClient,
  route: HoldingRoute,
  args: {
    direction: MoveDirection
    amount: bigint
    proverTip?: bigint
    /** Below the current rate, in basis points. Defaults by direction. */
    bufferBps?: bigint
    /** The memo the burn will carry, which sizes its recovery data. */
    recoveryMemo: Buffer
  },
): Promise<MoveQuote> {
  const { direction, amount, proverTip = 0n } = args
  const bufferBps = args.bufferBps ?? MOVE_BUFFER_BPS[direction]
  if (amount <= proverTip) throw tipsExceedAmount(amount, proverTip)
  assertMoveFits(route, direction, args.recoveryMemo)
  try {
    const fee = await moveFee(client, route, direction)
    if (amount - proverTip <= fee) throw tipsExceedAmount(amount, proverTip + fee)
    const routed = calculateMultiStepRemainder({
      amount,
      proverTip,
      relayerTip: 0n,
      feePoolCut: fee,
      fixed: [],
    })
    const terms = await readMoveTerms(route, direction, routed, bufferBps)
    const { deployment } = route
    const { source } = moveEnds(deployment, direction)
    const compiled = compileMove(route, {
      direction,
      minOut: terms.minOut,
      conversionMinOut: terms.conversion.minOut,
      recipientCommitment: SIMULATION_COMMITMENT,
    })
    // The route as the release runs it: the fee's transfer, then the rest, held to its floors.
    await simulateExecutorRoute(
      client,
      deployment,
      source,
      withMoveFee(source, fee, compiled.route),
      {
        executed: amount - proverTip,
        relayerTip: 0n,
      },
    )
    return {
      direction,
      amount,
      proverTip,
      fee,
      routed,
      conversionFee: terms.conversion.fee,
      conversionOut: terms.conversion.out,
      conversionMinOut: terms.conversion.minOut,
      expectedOut: terms.expectedOut,
      minOut: terms.minOut,
    }
  } catch (error) {
    if (error instanceof WalletError) throw error
    throw new WalletError("move.routeUnread", String(error), { cause: error })
  }
}

/**
 * What a move pays the fee jar, in the token it burns: `MOVE_FEE_USD` of the base's token moving
 * in, and moving out the vault's shares worth it at their price now, rounded up.
 */
export async function moveFee(
  client: Pick<PublicClient, "readContract">,
  route: Pick<HoldingRoute, "deployment" | "terms">,
  direction: MoveDirection,
): Promise<bigint> {
  if (direction === "in") return MOVE_FEE_USD
  const { usdPerShare, decimals } = await vaultSharePrice(client, route)
  return (MOVE_FEE_USD * 10n ** BigInt(decimals) + usdPerShare - 1n) / usdPerShare
}

/**
 * What one whole vault share is worth in USD, 18 decimals: the assets it converts to now, each
 * whole asset at one USD.
 */
async function vaultSharePrice(
  client: Pick<PublicClient, "readContract">,
  { deployment, terms }: Pick<HoldingRoute, "deployment" | "terms">,
): Promise<{ usdPerShare: bigint; decimals: number }> {
  const decimals = (token: Address) =>
    client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" })
  const [shareDecimals, assetDecimals] = await Promise.all([
    decimals(deployment.held.token),
    decimals(deployment.held.asset),
  ])
  const assets = await terms.reader.convertToAssets(10n ** BigInt(shareDecimals))
  return { usdPerShare: assets * 10n ** BigInt(18 - assetDecimals), decimals: shareDecimals }
}

/** `expectedOut` less `bufferBps`, rounded down. */
export function bufferedMinOut(expectedOut: bigint, bufferBps: bigint): bigint {
  if (bufferBps < 0n || bufferBps >= BPS) throw new RangeError(`buffer ${bufferBps} bps`)
  return (expectedOut * (BPS - bufferBps)) / BPS
}

interface MoveTerms {
  /** What the terms step returns for the routed amount at the current rate. */
  expectedOut: bigint
  minOut: bigint
  conversion: ConversionQuote
}

/**
 * The terms step's terms for `routed`. The conversion runs before the terms step moving in, after
 * it moving out, and the step after it is floored on its `minOut`.
 */
async function readMoveTerms(
  { conversion, terms }: HoldingRoute,
  direction: MoveDirection,
  routed: bigint,
  bufferBps: bigint,
): Promise<MoveTerms> {
  const { reader } = terms
  if (direction === "in") {
    const converted = await conversion.quote("in", routed)
    const [expectedOut, floor] = await Promise.all([
      reader.previewDeposit(converted.out),
      reader.previewDeposit(converted.minOut),
    ])
    return { expectedOut, minOut: bufferedMinOut(floor, bufferBps), conversion: converted }
  }
  const expectedOut = await reader.previewRedeem(routed)
  const minOut = bufferedMinOut(expectedOut, bufferBps)
  return { expectedOut, minOut, conversion: await conversion.quote("out", minOut) }
}

/**
 * Runs `route` on the executor, called by `source.portal` with `executed` of its token, which a
 * state override gives the executor; the route gets what `relayerTip` leaves. Throws
 * `move.routeUnread` when the route reverts.
 */
export async function simulateExecutorRoute(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  deployment: Pick<HoldingDeployment, "executor">,
  source: { portal: Address; token: Address },
  route: CompiledRoute,
  { executed, relayerTip }: { executed: bigint; relayerTip: bigint },
): Promise<void> {
  const payload: MultiStepPayload = {
    relayerTip,
    recoveryCommitment: SIMULATION_COMMITMENT,
    ...route,
    remainderRecipient: route.remainderRecipient ?? zeroAddress,
  }
  const relayerPayload = encodeExecutorRelayerPayload({
    tipRecipient: EthAddress.fromString(SIMULATION_TIP_RECIPIENT),
  })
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
                bytesToHex(relayerPayload),
              ],
            }),
          },
        ],
      },
    ],
  })
  const call = block?.calls[0]
  if (!call) throw new WalletError("move.routeUnread", "the simulation returned no call")
  if (call.status === "failure") {
    const { error } = call
    const reason = error instanceof BaseError ? error.shortMessage : error.message
    throw new WalletError("move.routeUnread", `the route reverts: ${reason}`, { cause: error })
  }
}
