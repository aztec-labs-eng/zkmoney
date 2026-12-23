import { weiToUSD } from './eth_usd_price_feed.js';

/**
 * Gas of one epoch proof submission through the FirstProverProofSubmitter: a part every proof pays and a part for
 * each checkpoint it covers. The fixed part is the Honk verification, the committee attestations, the blob point
 * evaluation and the submitter's proven-tip check. Each checkpoint adds its header in calldata, the check of that
 * header against its stored hash, its public inputs and its turn in the reward loop.
 *
 * The base is fitted to the receipts of the Aztec v5 rollups' `L2ProofVerified` transactions, with the submitter's
 * capture (about 58k) added where a proof paid none and 33 of 48 committee signatures in each: mainnet, 52 first
 * proofs of 24 to 32 checkpoints, 1.49M + 22.1k per checkpoint; Sepolia testnet, 52 of 8 to 32, 1.53M + 18.4k. The
 * per-checkpoint gas is the rollup benchmark's with the mock verifier (661k at 1 checkpoint, 980k at 8, 1.29M at 16,
 * 1.80M at 32), where every sequencer's reward slot is written cold; mainnet sequencers mostly hold a balance, so
 * the chain's slope is 15k lower. A proof that extends an epoch already partly proven costs less, so it is left out.
 * The FirstProverProofSubmitter's proven-tip check costs about 21k, so the base is about 37k above the cost of a
 * proof through it.
 */
const SUBMIT_EPOCH_PROOF_BASE_GAS = 1_500_000n;
const SUBMIT_EPOCH_PROOF_GAS_PER_CHECKPOINT = 37_000n;

/** Gas of a transaction that claims the tip of one withdrawal. */
const CLAIM_TIP_GAS = 190_000n;

/** Gas of a proof that covers `checkpointCount` checkpoints. */
export function submitEpochProofGas(checkpointCount: bigint): bigint {
  return SUBMIT_EPOCH_PROOF_BASE_GAS + SUBMIT_EPOCH_PROOF_GAS_PER_CHECKPOINT * checkpointCount;
}

export interface ProverTipQuoteInput {
  /** The per-gas price the proof submission and the claim transaction are expected to pay. */
  gasPriceWei: bigint;
  /** ETH/USD feed answer, scaled by `10**ETH_USD_FEED_DECIMALS`. */
  usdPerEth: bigint;
  /** Checkpoints the proof covers, the withdrawal's checkpoint included: its one-based index in the epoch. */
  checkpointCount: bigint;
}

/**
 * The tip that pays a prover for an early proof of one withdrawal: the gas of the proof and of the claim of the tip.
 * In 18-decimal USD, rounded up, and so in the units of an 18-decimal dollar token.
 */
export function quoteProverTip({ gasPriceWei, usdPerEth, checkpointCount }: ProverTipQuoteInput): bigint {
  return weiToUSD((submitEpochProofGas(checkpointCount) + CLAIM_TIP_GAS) * gasPriceWei, usdPerEth);
}
