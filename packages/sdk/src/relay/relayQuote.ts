/**
 * Prices a relay request in AZTEC: the two gas price caps and the relay tip.
 *
 * A relayer runs a request only while `maxAztecPerGas` covers the max fee per gas of its
 * transaction, `maxPriorityAztecPerGas` covers its priority fee, and the relay tip covers its later
 * claim. It converts at the rollup's `getEthPerFeeAsset`.
 */
import {
  CLAIM_GAS_ALLOWANCE,
  LATENCY_TIP_GAS_ALLOWANCE,
  PROOF_BASE_GAS,
  PROOF_GAS_PER_CHECKPOINT,
  ethToFeeAsset,
} from "@aztec-relay/relay-lib"
import { parseAbi, type Address, type PublicClient } from "viem"

export { claimBaseFee } from "@aztec-relay/relay-lib"

/** What a quote reads from L1. Fees are in wei per gas. */
export interface RelayQuoteInputs {
  /** The base fee of the pending L1 block. */
  baseFee: bigint
  /** The priority fee that a transaction sent now would pay. */
  priorityFee: bigint
  /** {@link claimBaseFee}: a cheap base fee of the last day. */
  claimBaseFee: bigint
  /** The rollup's `getEthPerFeeAsset`. */
  ethPerFeeAsset: bigint
}

/** What a quote reads its inputs through. */
export interface RelayQuoteReads {
  l1: Pick<PublicClient, "getBlock" | "estimateMaxPriorityFeePerGas" | "readContract">
  /**
   * {@link claimBaseFee} of that L1. It reads a day of blocks in several calls, one after another,
   * and barely moves in minutes, so a caller that quotes often keeps it.
   */
  claimBaseFee(): Promise<bigint>
}

const ROLLUP_ABI = parseAbi(["function getEthPerFeeAsset() view returns (uint256)"])

/** Reads a quote's inputs from L1. `rollup` is the Aztec rollup, which prices the fee asset. */
export async function readRelayQuoteInputs(
  reads: RelayQuoteReads,
  rollup: Address,
): Promise<RelayQuoteInputs> {
  const { l1 } = reads
  const [pending, priorityFee, claimBaseFee, ethPerFeeAsset] = await Promise.all([
    l1.getBlock({ blockTag: "pending" }),
    l1.estimateMaxPriorityFeePerGas(),
    reads.claimBaseFee(),
    l1.readContract({ address: rollup, abi: ROLLUP_ABI, functionName: "getEthPerFeeAsset" }),
  ])
  // A price of zero would price every relay at infinity.
  if (ethPerFeeAsset <= 0n) throw new Error(`rollup ${rollup} reports no price for its fee asset`)
  return { baseFee: pending.baseFeePerGas ?? 0n, priorityFee, claimBaseFee, ethPerFeeAsset }
}

/** The AZTEC a request offers, in base units. */
export interface RelayPrice {
  maxAztecPerGas: bigint
  maxPriorityAztecPerGas: bigint
  relayTip: bigint
}

interface Ratio {
  num: bigint
  den: bigint
}

/** A relayer's own max fee over the base fee: viem's default. A request covers it, then the headroom. */
export const RELAYER_BASE_FEE_FACTOR: Ratio = { num: 6n, den: 5n }
/** Room for the base fee to rise in the minutes before a relayer runs a call whose request is in a
 *  block. */
export const BASE_FEE_HEADROOM: Ratio = { num: 5n, den: 4n }
/** The same for a call that waits for a proof, such as a withdrawal: it runs up to an hour later. */
export const BASE_FEE_HEADROOM_AFTER_PROOF: Ratio = { num: 3n, den: 2n }
/** Room for a relayer whose node suggests a higher priority fee than ours. */
export const PRIORITY_FEE_HEADROOM: Ratio = { num: 2n, den: 1n }
/** On top of the claim's cost: room for price moves, and the relayer's profit. */
export const RELAY_TIP_MARGIN: Ratio = { num: 3n, den: 2n }
/** The room a request keeps when the allowance pays for no more. With less, it would likely expire. */
export const LOWEST_OFFER_HEADROOM: Ratio = { num: 11n, den: 10n }
/** Room for L1 fees to rise until a prover decides on a latency tip, minutes after the request. */
export const LATENCY_TIP_HEADROOM: Ratio = { num: 3n, den: 2n }

const scaleUp = (value: bigint, { num, den }: Ratio) => (value * num + den - 1n) / den

/** The L1 cost of the claim that a relay tip pays for, in wei. */
const relayClaimCost = (inputs: RelayQuoteInputs, withLatencyTip: boolean) =>
  (CLAIM_GAS_ALLOWANCE + (withLatencyTip ? LATENCY_TIP_GAS_ALLOWANCE : 0n)) *
  (inputs.claimBaseFee + inputs.priorityFee)

/** The least a request offers for a relayer to run it at the fees read now. */
export function relayerPrice(
  inputs: RelayQuoteInputs,
  opts: { withLatencyTip: boolean },
): RelayPrice {
  const maxFeePerGas = scaleUp(inputs.baseFee, RELAYER_BASE_FEE_FACTOR) + inputs.priorityFee
  return {
    maxAztecPerGas: ethToFeeAsset(maxFeePerGas, inputs.ethPerFeeAsset),
    maxPriorityAztecPerGas: ethToFeeAsset(inputs.priorityFee, inputs.ethPerFeeAsset),
    relayTip: ethToFeeAsset(relayClaimCost(inputs, opts.withLatencyTip), inputs.ethPerFeeAsset),
  }
}

/** The price of a request quoted now: `relayerPrice` with room for fees to rise. */
export function priceRelay(
  inputs: RelayQuoteInputs,
  opts: { waitsForProof: boolean; withLatencyTip: boolean },
): RelayPrice {
  const priorityFee = scaleUp(inputs.priorityFee, PRIORITY_FEE_HEADROOM)
  const headroom = opts.waitsForProof ? BASE_FEE_HEADROOM_AFTER_PROOF : BASE_FEE_HEADROOM
  const relayerBaseFee = scaleUp(inputs.baseFee, RELAYER_BASE_FEE_FACTOR)
  const claimCost = relayClaimCost(inputs, opts.withLatencyTip)
  return {
    maxAztecPerGas: ethToFeeAsset(
      scaleUp(relayerBaseFee, headroom) + priorityFee,
      inputs.ethPerFeeAsset,
    ),
    maxPriorityAztecPerGas: ethToFeeAsset(priorityFee, inputs.ethPerFeeAsset),
    relayTip: ethToFeeAsset(scaleUp(claimCost, RELAY_TIP_MARGIN), inputs.ethPerFeeAsset),
  }
}

/** The least the wallet offers: `relayerPrice` with a little room, in the terms that set a request's cost. */
export function lowestPrice(
  inputs: RelayQuoteInputs,
  opts: { withLatencyTip: boolean },
): Pick<RelayPrice, "maxAztecPerGas" | "relayTip"> {
  const least = relayerPrice(inputs, opts)
  return {
    maxAztecPerGas: scaleUp(least.maxAztecPerGas, LOWEST_OFFER_HEADROOM),
    relayTip: scaleUp(least.relayTip, LOWEST_OFFER_HEADROOM),
  }
}

/**
 * What an early proof of an epoch's first `checkpoints` checkpoints and the claim of its tip cost a prover, in wei,
 * with room for fees to rise. It prices both the latency tip and what a faster withdrawal costs its user.
 */
export function earlyProofCost(
  inputs: Pick<RelayQuoteInputs, "baseFee" | "priorityFee">,
  checkpoints: bigint,
): bigint {
  const proofGas = PROOF_BASE_GAS + PROOF_GAS_PER_CHECKPOINT * checkpoints
  const gas = proofGas + CLAIM_GAS_ALLOWANCE + LATENCY_TIP_GAS_ALLOWANCE
  return scaleUp(gas * (inputs.baseFee + inputs.priorityFee), LATENCY_TIP_HEADROOM)
}

/**
 * The latency tip that alone pays a prover its `earlyProofCost`. aztec-relay's relayer starts that proof once the
 * latency tips of its checkpoints cover it.
 */
export function priceLatencyTip(inputs: RelayQuoteInputs, checkpoints: bigint): bigint {
  return ethToFeeAsset(earlyProofCost(inputs, checkpoints), inputs.ethPerFeeAsset)
}
