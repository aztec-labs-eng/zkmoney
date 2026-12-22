import { weiToUSD } from './eth_usd_price_feed.js';

export interface SubmitEpochProofGasModel {
  baseGas: bigint;
  gasPerCheckpoint: bigint;
}

export const ROLLUP__SUBMIT_EPOCH_PROOF_GAS_MODEL: SubmitEpochProofGasModel = {
  baseGas: 1_500_000n,
  gasPerCheckpoint: 37_000n,
};

export function submitEpochProofGas(
  checkpointCount: bigint,
  model: SubmitEpochProofGasModel = ROLLUP__SUBMIT_EPOCH_PROOF_GAS_MODEL,
): bigint {
  return model.baseGas + model.gasPerCheckpoint * checkpointCount;
}

export interface ClaimProverTipsGasModel {
  baseGas: bigint;
  gasPerClaim: bigint;
}

export const PORTAL__CLAIM_PROVER_TIPS_GAS_MODEL: ClaimProverTipsGasModel = {
  baseGas: 60_000n,
  gasPerClaim: 130_000n,
};

export function claimProverTipsGas(
  claimCount: bigint,
  model: ClaimProverTipsGasModel = PORTAL__CLAIM_PROVER_TIPS_GAS_MODEL,
): bigint {
  return claimCount === 0n ? 0n : model.baseGas + model.gasPerClaim * claimCount;
}

export const EARLY_SUBMIT_POLICY__MIN_EPOCH_PROFIT = 0n;
export const EARLY_SUBMIT_POLICY__MIN_EPOCH_PROFIT_MARGIN_BPS = 0n;

export const EARLY_SUBMIT_POLICY__PROVING_COST_PER_CHECKPOINT = 0n;

export const BPS_DENOMINATOR = 10_000n;

export interface PartialEpochProofTerms {
  minEpochProfit: bigint;
  minEpochProfitMarginBps: bigint;
  provingCostPerCheckpoint: bigint;
}

export interface PartialEpochProofProfitInput extends PartialEpochProofTerms {
  rewardValue: bigint;
  gasCostValue: bigint;
  checkpointCount: bigint;
}

export interface PartialEpochProofProfit {
  profit: bigint;
  provingCostValue: bigint;
  profitable: boolean;
}

export function computePartialEpochProofProfit(input: PartialEpochProofProfitInput): PartialEpochProofProfit {
  const provingCostValue = input.provingCostPerCheckpoint * input.checkpointCount;
  const profit = input.rewardValue - input.gasCostValue - provingCostValue;
  const profitable =
    profit >= input.minEpochProfit && profit * BPS_DENOMINATOR >= input.rewardValue * input.minEpochProfitMarginBps;
  return { profit, provingCostValue, profitable };
}

export interface PortalTokenPrice {
  usdPerToken: bigint;
  decimals: number;
}

export const PAR_TOKEN_PRICE: PortalTokenPrice = { usdPerToken: 10n ** 18n, decimals: 18 };

export interface ProverTipQuoteInput extends Partial<PartialEpochProofTerms> {
  gasPriceWei: bigint;
  usdPerEth: bigint;
  subsidyForOneClaim: bigint;
  checkpointCount: bigint;
  submitEpochProofGasModel?: SubmitEpochProofGasModel;
  claimProverTipsGasModel?: ClaimProverTipsGasModel;
  tokenPrice?: PortalTokenPrice;
}

export function quoteProverTip(input: ProverTipQuoteInput): bigint {
  const minEpochProfit = input.minEpochProfit ?? EARLY_SUBMIT_POLICY__MIN_EPOCH_PROFIT;
  const marginBps = input.minEpochProfitMarginBps ?? EARLY_SUBMIT_POLICY__MIN_EPOCH_PROFIT_MARGIN_BPS;
  const provingCostPerCheckpoint = input.provingCostPerCheckpoint ?? EARLY_SUBMIT_POLICY__PROVING_COST_PER_CHECKPOINT;
  const gas =
    submitEpochProofGas(input.checkpointCount, input.submitEpochProofGasModel) +
    claimProverTipsGas(1n, input.claimProverTipsGasModel);
  if (marginBps >= BPS_DENOMINATOR) {
    throw new Error(`no prover tip meets a min epoch profit margin of ${marginBps} bps`);
  }

  const cost = weiToUSD(gas * input.gasPriceWei, input.usdPerEth) + provingCostPerCheckpoint * input.checkpointCount;
  const marginDenominator = BPS_DENOMINATOR - marginBps;
  const minRewardForMargin = cost > 0n ? (cost * BPS_DENOMINATOR + marginDenominator - 1n) / marginDenominator : 0n;
  const minReward = maxBigInt(cost + minEpochProfit, minRewardForMargin);
  const { usdPerToken, decimals } = input.tokenPrice ?? PAR_TOKEN_PRICE;
  const tokenScale = 10n ** BigInt(decimals);
  const minRewardTokens = (minReward * tokenScale + usdPerToken - 1n) / usdPerToken;
  return maxBigInt(0n, minRewardTokens - input.subsidyForOneClaim);
}

function maxBigInt(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}
