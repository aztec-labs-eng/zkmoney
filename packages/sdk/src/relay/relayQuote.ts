/**
 * Prices a relay request in AZTEC: the two gas price caps and the relay tip.
 *
 * A relayer runs a request only while `maxAztecPerGas` covers the max fee per gas of its
 * transaction, `maxPriorityAztecPerGas` covers its priority fee, and the relay tip covers its later
 * claim. It converts at the rollup's `getEthPerFeeAsset`.
 */
import { claimBaseFee, ethToFeeAsset } from "@aztec-relay/relay-lib"
import { submitEpochProofGas } from "@obsidion/app-client/partial_epoch_proof_profit.js"
import { parseAbi, type Address, type PublicClient } from "viem"

/** What a quote reads from L1. Fees are in wei per gas. */
export interface RelayQuoteInputs {
  /** The base fee of the pending L1 block. */
  baseFee: bigint
  /** The priority fee that a transaction sent now would pay. */
  priorityFee: bigint
  /** `claimBaseFee` of `@aztec-relay/relay-lib`: a cheap base fee of the last day. */
  claimBaseFee: bigint
  /** The rollup's `getEthPerFeeAsset`. */
  ethPerFeeAsset: bigint
}

const ROLLUP_ABI = parseAbi(["function getEthPerFeeAsset() view returns (uint256)"])

/** Reads a quote's inputs from L1. `rollup` is the Aztec rollup, which prices the fee asset. */
export async function readRelayQuoteInputs(
  l1: Pick<
    PublicClient,
    | "getBlock"
    | "getBlockNumber"
    | "getFeeHistory"
    | "estimateMaxPriorityFeePerGas"
    | "readContract"
  >,
  rollup: Address,
): Promise<RelayQuoteInputs> {
  const [pending, priorityFee, claim, ethPerFeeAsset] = await Promise.all([
    l1.getBlock({ blockTag: "pending" }),
    l1.estimateMaxPriorityFeePerGas(),
    claimBaseFee(l1),
    l1.readContract({ address: rollup, abi: ROLLUP_ABI, functionName: "getEthPerFeeAsset" }),
  ])
  // A price of zero would price every relay at infinity.
  if (ethPerFeeAsset <= 0n) throw new Error(`rollup ${rollup} reports no price for its fee asset`)
  return { baseFee: pending.baseFeePerGas ?? 0n, priorityFee, claimBaseFee: claim, ethPerFeeAsset }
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

/** Room for the base fee to rise in the minutes before a relayer runs a call whose request is in a
 *  block. A relayer's own max fee is 1.2 times the base fee, so a quarter of the room is left. */
export const BASE_FEE_HEADROOM: Ratio = { num: 3n, den: 2n }
/** The same for a call that waits for a proof, such as a withdrawal: it runs up to an hour later. */
export const BASE_FEE_HEADROOM_AFTER_PROOF: Ratio = { num: 2n, den: 1n }
/** Room for a relayer whose node suggests a higher priority fee than ours. */
export const PRIORITY_FEE_HEADROOM: Ratio = { num: 2n, den: 1n }
/** Gas of the relayer's later claim, which the relay tip pays for. */
export const RELAY_CLAIM_GAS = 120_000n
/** What a latency tip adds to that claim. */
export const RELAY_CLAIM_LATENCY_GAS = 100_000n
/** On top of the claim's cost: room for price moves, and the relayer's profit. */
export const RELAY_TIP_MARGIN: Ratio = { num: 3n, den: 2n }
/** Room for L1 fees to rise until a prover decides on a latency tip, minutes after the request. */
export const LATENCY_TIP_HEADROOM: Ratio = { num: 3n, den: 2n }

const scaleUp = (value: bigint, { num, den }: Ratio) => (value * num + den - 1n) / den

/** The price of a request quoted now. */
export function priceRelay(
  inputs: RelayQuoteInputs,
  opts: { waitsForProof: boolean; withLatencyTip: boolean },
): RelayPrice {
  const priorityFee = scaleUp(inputs.priorityFee, PRIORITY_FEE_HEADROOM)
  const headroom = opts.waitsForProof ? BASE_FEE_HEADROOM_AFTER_PROOF : BASE_FEE_HEADROOM
  const claimGas = RELAY_CLAIM_GAS + (opts.withLatencyTip ? RELAY_CLAIM_LATENCY_GAS : 0n)
  const claimCost = claimGas * (inputs.claimBaseFee + inputs.priorityFee)
  return {
    maxAztecPerGas: ethToFeeAsset(
      scaleUp(inputs.baseFee, headroom) + priorityFee,
      inputs.ethPerFeeAsset,
    ),
    maxPriorityAztecPerGas: ethToFeeAsset(priorityFee, inputs.ethPerFeeAsset),
    relayTip: ethToFeeAsset(scaleUp(claimCost, RELAY_TIP_MARGIN), inputs.ethPerFeeAsset),
  }
}

/**
 * The latency tip that alone pays a prover for an early proof of an epoch's first `checkpoints` checkpoints, and for
 * the claim of the tip. aztec-relay's relayer starts that proof once the latency tips of its checkpoints cover both.
 */
export function priceLatencyTip(inputs: RelayQuoteInputs, checkpoints: bigint): bigint {
  const gas = submitEpochProofGas(checkpoints) + RELAY_CLAIM_GAS + RELAY_CLAIM_LATENCY_GAS
  const cost = gas * (inputs.baseFee + inputs.priorityFee)
  return ethToFeeAsset(scaleUp(cost, LATENCY_TIP_HEADROOM), inputs.ethPerFeeAsset)
}
