import type { NO_TOKEN, Step, acrossSteps } from '@obsidion/l1-contracts/multi_step/index.js';

import type { Address } from 'viem';

import type { BridgeProvider, BridgeRequest, EvmDestination, Quote } from '../types.js';
import { type AcrossApiOptions, fetchAcrossSuggestedFees } from './across_api.js';

export type AcrossProviderConfig = {
  steps: ReturnType<typeof acrossSteps>;
  api?: AcrossApiOptions;
};

export type AcrossRequest<In extends Address = Address> = BridgeRequest<EvmDestination> & {
  token: In;
};

export type AcrossStepOptions = {
  recipient: Address;
  refundTo: Address;
};

export type AcrossQuote<In extends Address = Address> = Quote & {
  token: In;
  destination: EvmDestination;
  outputDecimals: number;
  fee: bigint;
  fillTime: number;
};

export function across(config: AcrossProviderConfig) {
  return {
    async quote<In extends Address>(request: AcrossRequest<In>): Promise<AcrossQuote<In> | undefined> {
      const fees = await fetchAcrossSuggestedFees(
        {
          inputToken: request.token,
          outputToken: request.destination.token,
          destinationChainId: request.destination.chainId,
          amount: request.amount,
        },
        config.api,
      );
      if (!fees) {
        return undefined;
      }
      if (request.amount < fees.minDeposit || request.amount > fees.maxDeposit) {
        throw new Error(`Across takes from ${fees.minDeposit} to ${fees.maxDeposit} of ${request.token}`);
      }
      const percentageFee = fees.totalRelayFee - fees.relayerGasFee;
      const fee = percentageFee + ACROSS_GAS_FEE_MARGIN * fees.relayerGasFee;
      if (request.amount <= fee) {
        throw new Error(`The Across fee (${fee}) takes the whole deposit (${request.amount})`);
      }
      const expectedOut = scale(request.amount - fee, fees.inputDecimals, fees.outputDecimals);
      return {
        token: request.token,
        destination: request.destination,
        outputDecimals: fees.outputDecimals,
        fee,
        fillTime: fees.estimatedFillTimeSec,
        expectedOut,
      };
    },

    step<In extends Address>(quote: AcrossQuote<In>, options: AcrossStepOptions): Step<In, NO_TOKEN> {
      return config.steps.deposit({
        inputToken: quote.token,
        destinationChainId: BigInt(quote.destination.chainId),
        outputToken: quote.destination.token,
        outputDecimals: quote.outputDecimals,
        recipient: options.recipient,
        fee: quote.fee,
        refundTo: options.refundTo,
        fillDeadlineOffset: ACROSS_FILL_DEADLINE_OFFSET,
      });
    },
  } satisfies BridgeProvider<AcrossRequest, AcrossQuote, AcrossStepOptions>;
}

function scale(amount: bigint, fromDecimals: number, toDecimals: number): bigint {
  return toDecimals >= fromDecimals
    ? amount * 10n ** BigInt(toDecimals - fromDecimals)
    : amount / 10n ** BigInt(fromDecimals - toDecimals);
}

export const ACROSS_FILL_DEADLINE_OFFSET = 6 * 3600;

const ACROSS_GAS_FEE_MARGIN = 2n;
