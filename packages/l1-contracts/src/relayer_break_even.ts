import { MAX_PRIORITY_FEE_WEI } from '@obsidion/core/constants';

const WEI_PER_ETH = 10n ** 18n;

export const MAX_FEE_HEADROOM_PERCENT = 100n;

export interface RelayerGasPrices {
  tokenWeiPerEth: bigint;
  priorityFeeWei: bigint;
  legacyExecutor: boolean;
}

export interface WithdrawalMinTipInput extends RelayerGasPrices {
  modeledTxGas: bigint;
  startPriceWei: bigint;
  maxSubsidy: bigint;
  subsidyBalance: bigint;
  baseFeeWei: bigint;
}

export interface DepositBreakEvenInput extends RelayerGasPrices {
  sweepGas: bigint;
  sweepTip: bigint;
  targetRelayerProfit: bigint;
  maxSubsidy: bigint;
  subsidyBalance: bigint;
}

export function withdrawalMinTip(input: WithdrawalMinTipInput): bigint {
  const { modeledTxGas: gas, baseFeeWei } = input;
  const gasPrice = baseFeeWei + priorityFee(input);
  const subsidy =
    gasPrice <= input.startPriceWei
      ? 0n
      : minOf(tokenAmountOf(gas, gasPrice - input.startPriceWei, input), input.maxSubsidy, input.subsidyBalance);
  const ceiling = input.legacyExecutor ? (baseFeeWei * (100n + MAX_FEE_HEADROOM_PERCENT)) / 100n : baseFeeWei;
  const cost = tokenAmountOf(gas, ceiling + priorityFee(input), input, WEI_PER_ETH - 1n);
  return maxOf(cost - subsidy, 0n);
}

export function depositBreakEvenBaseFee(input: DepositBreakEvenInput): bigint {
  const { sweepGas: gas, sweepTip: tip } = input;
  const subsidy = minOf(input.maxSubsidy, input.subsidyBalance);
  const slack = gasPriceOf(minOf(input.targetRelayerProfit, tip), gas, input);
  return breakEvenBaseFee({ gas, tip, subsidy, slack }, input);
}

interface Payout {
  gas: bigint;
  tip: bigint;
  subsidy: bigint;
  slack: bigint;
}

function breakEvenBaseFee(payout: Payout, prices: RelayerGasPrices): bigint {
  const tipOnly = baseFeeFor(payout.tip, payout.gas, prices);
  const capped = baseFeeFor(payout.tip + payout.subsidy, payout.gas, prices);
  const result = minOf(maxOf(uncappedLimit(payout.slack, capped, prices), tipOnly), capped);
  return maxOf(result, 0n);
}

function uncappedLimit(slack: bigint, capped: bigint, prices: RelayerGasPrices): bigint {
  if (!prices.legacyExecutor) {
    return slack >= 0n ? capped : 0n;
  }
  return maxOf((slack * 100n) / MAX_FEE_HEADROOM_PERCENT, 0n);
}

function baseFeeFor(amount: bigint, gas: bigint, prices: RelayerGasPrices): bigint {
  const percent = prices.legacyExecutor ? 100n + MAX_FEE_HEADROOM_PERCENT : 100n;
  return ((gasPriceOf(amount, gas, prices) - priorityFee(prices)) * 100n) / percent;
}

function gasPriceOf(amount: bigint, gas: bigint, prices: RelayerGasPrices): bigint {
  return (amount * WEI_PER_ETH) / (gas * prices.tokenWeiPerEth);
}

function tokenAmountOf(gas: bigint, gasPrice: bigint, prices: RelayerGasPrices, roundUp = 0n): bigint {
  return (gas * gasPrice * prices.tokenWeiPerEth + roundUp) / WEI_PER_ETH;
}

function priorityFee(prices: RelayerGasPrices): bigint {
  return minOf(prices.priorityFeeWei, MAX_PRIORITY_FEE_WEI);
}

function minOf(...values: bigint[]): bigint {
  return values.reduce((a, b) => (a < b ? a : b));
}

function maxOf(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}
