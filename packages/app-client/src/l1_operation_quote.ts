import { minBigint } from '@aztec-labs/foundation/bigint';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { OperationExecutorAbi } from '@obsidion/l1-contracts/artifacts.js';
import {
  LegacyOperationExecutorAbi,
  type OperationExecutorVersion,
  readOperationExecutorVersion,
} from '@obsidion/l1-contracts/legacy_operation_executor.js';
import { MAX_PRIORITY_FEE_WEI } from '@obsidion/core/constants';
import { MAX_FEE_HEADROOM_PERCENT } from '@obsidion/l1-contracts/relayer_break_even.js';

import {
  type Address,
  type FeeValuesEIP1559,
  type Hex,
  type PublicClient,
  type StateOverride,
  encodeFunctionData,
} from 'viem';

import { type PriceOracle, readTokenUnitsPerEth } from './price_oracle/price_oracle.js';

export const UINT256_EXTRA_CALLDATA_GAS = 32n * (16n - 4n);

export const GAS_COST_ARGS_CALLDATA_GAS = 2n * UINT256_EXTRA_CALLDATA_GAS;

export const WEI_PER_ETH = 10n ** 18n;

export const MAX_TRANSACTION_GAS = 2n ** 24n;

const MAX_SIMULATION_GAS = 15_000_000n;

export { MAX_FEE_HEADROOM_PERCENT };

export const SIMULATED_SENDER_BALANCE = 2n ** 128n;

export const LEGACY_OPERATION_EXECUTOR_ABI = LegacyOperationExecutorAbi;

export { type OperationExecutorVersion, readOperationExecutorVersion };

export interface ExecuteGasCostArgs {
  gasToCover: bigint;
  tokenWeiPerEth: bigint;
}

export const NO_EXECUTE_GAS_COST: ExecuteGasCostArgs = { gasToCover: 0n, tokenWeiPerEth: 0n };

export function encodeOperationExecute(
  version: OperationExecutorVersion,
  operation: { target: Address; calldata: Hex; payoutToken: Address },
  minPayout: bigint,
  gasCostArgs: ExecuteGasCostArgs = NO_EXECUTE_GAS_COST,
): Hex {
  const { target, calldata, payoutToken } = operation;
  if (version === 'legacy') {
    if (gasCostArgs.gasToCover !== 0n || gasCostArgs.tokenWeiPerEth !== 0n) {
      throw new Error('a legacy OperationExecutor takes no gas cost; give the floor in minPayout');
    }
    return encodeFunctionData({
      abi: LEGACY_OPERATION_EXECUTOR_ABI,
      functionName: 'execute',
      args: [target, calldata, payoutToken, minPayout],
    });
  }
  return encodeFunctionData({
    abi: OperationExecutorAbi,
    functionName: 'execute',
    args: [target, calldata, payoutToken, minPayout, gasCostArgs.gasToCover, gasCostArgs.tokenWeiPerEth],
  });
}

export interface L1OperationQuoteBlock {
  number: bigint;
  baseFeePerGas: bigint | null;
  gasLimit?: bigint;
}

export function gasCostInToken(gasToCover: bigint, gasPrice: bigint, tokenWeiPerEth: bigint): bigint {
  return (gasToCover * gasPrice * tokenWeiPerEth + WEI_PER_ETH - 1n) / WEI_PER_ETH;
}

export function simulationGasLimit(quoteBlock: L1OperationQuoteBlock): bigint {
  return quoteBlock.gasLimit === undefined ? MAX_SIMULATION_GAS : minBigint(quoteBlock.gasLimit, MAX_SIMULATION_GAS);
}

export function l1OperationGasLimit(gasUsed: bigint, quoteBlock: L1OperationQuoteBlock): bigint {
  return minBigint((gasUsed * 3n) / 2n, simulationGasLimit(quoteBlock));
}

export function nextL1OperationGasLimit(gasLimit: bigint, quoteBlock: L1OperationQuoteBlock): bigint | undefined {
  const cap = simulationGasLimit(quoteBlock);
  return gasLimit >= cap ? undefined : minBigint(gasLimit * 2n, cap);
}

export function minGasToCover(gasLimit: bigint): bigint {
  return (gasLimit * 2n + 2n) / 3n;
}

export function gasCostAtQuotePrice(
  gasToCover: bigint,
  quoteBlock: L1OperationQuoteBlock,
  feeValues: FeeValuesEIP1559,
  tokenWeiPerEth: bigint,
): bigint {
  return gasCostInToken(gasToCover, baseFeeOf(quoteBlock) + feeValues.maxPriorityFeePerGas, tokenWeiPerEth);
}

export async function estimateL1OperationFeeValues(
  client: Pick<PublicClient, 'getBlock' | 'estimateMaxPriorityFeePerGas'>,
  quoteBlock?: L1OperationQuoteBlock,
): Promise<FeeValuesEIP1559> {
  const [block, estimatedPriorityFeePerGas] = await Promise.all([
    quoteBlock ?? client.getBlock({ blockTag: 'latest' }),
    client.estimateMaxPriorityFeePerGas(),
  ]);
  const maxPriorityFeePerGas = minBigint(estimatedPriorityFeePerGas, MAX_PRIORITY_FEE_WEI);
  const maxBaseFeePerGas = (baseFeeOf(block) * (100n + MAX_FEE_HEADROOM_PERCENT)) / 100n;
  return { maxFeePerGas: maxBaseFeePerGas + maxPriorityFeePerGas, maxPriorityFeePerGas };
}

export interface SimulateL1OperationArgs {
  executor: Address;
  executorVersion?: OperationExecutorVersion;
  legacyExecutor?: boolean;
  sender: Address;
  operation: { target: Address; calldata: Hex; payoutToken: Address };
  feeValues: FeeValuesEIP1559;
  minPayout?: bigint;
  quoteBlock?: L1OperationQuoteBlock;
  gas?: bigint;
  stateOverrides?: StateOverride;
}

export async function simulateL1Operation(
  client: Pick<PublicClient, 'getBlock' | 'simulateBlocks'>,
  args: SimulateL1OperationArgs,
) {
  const { executor, sender, operation, feeValues, minPayout = 0n, stateOverrides = [] } = args;
  const executorVersion = executorVersionOf(args);
  const quoteBlock = args.quoteBlock ?? (await client.getBlock({ blockTag: 'latest' }));
  const baseFeePerGas = baseFeeOf(quoteBlock);
  const gas = args.gas ?? simulationGasLimit(quoteBlock);
  const [block] = await client.simulateBlocks({
    blockNumber: quoteBlock.number,
    blocks: [
      {
        blockOverrides: { baseFeePerGas },
        stateOverrides: [{ address: sender, balance: SIMULATED_SENDER_BALANCE }, ...stateOverrides],
        calls: [
          {
            to: executor,
            ...executeCall(executorVersion, operation, minPayout),
            from: sender,
            gas,
            ...feeValues,
          },
        ],
      },
    ],
    traceTransfers: true,
    validation: true,
  });
  const [call] = block!.calls;
  if (call.status === 'failure') {
    return call;
  }
  return {
    ...call,
    blockNumber: quoteBlock.number,
    baseFeePerGas,
    gasToCover: call.gasUsed + GAS_COST_ARGS_CALLDATA_GAS,
  };
}

export function relayerGasCost(
  version: OperationExecutorVersion,
  gasToCover: bigint,
  quoteBlock: L1OperationQuoteBlock,
  feeValues: FeeValuesEIP1559,
  tokenWeiPerEth: bigint,
): bigint {
  return version === 'legacy'
    ? gasCostInToken(gasToCover, feeValues.maxFeePerGas, tokenWeiPerEth)
    : gasCostAtQuotePrice(gasToCover, quoteBlock, feeValues, tokenWeiPerEth);
}

export async function quoteL1Operation(
  client: Pick<PublicClient, 'getBlock' | 'estimateMaxPriorityFeePerGas' | 'simulateBlocks'>,
  args: Omit<SimulateL1OperationArgs, 'feeValues' | 'minPayout' | 'quoteBlock'> & {
    payout: bigint;
    priceOracle: PriceOracle;
  },
) {
  const { payout, priceOracle, ...simulation } = args;
  const quoteBlock = await client.getBlock({ blockTag: 'latest' });
  const [feeValues, tokenWeiPerEth] = await Promise.all([
    estimateL1OperationFeeValues(client, quoteBlock),
    readTokenUnitsPerEth(priceOracle, EthAddress.fromString(args.operation.payoutToken)),
  ]);
  const result = await simulateL1Operation(client, { ...simulation, feeValues, minPayout: payout, quoteBlock });
  if (result.status === 'failure') {
    throw new Error(`L1 operation simulation failed: ${result.error.message}`);
  }
  return {
    ...feeValues,
    gasUsed: result.gasUsed,
    baseFeePerGas: result.baseFeePerGas,
    tokenWeiPerEth,
    minPayout: relayerGasCost(executorVersionOf(args), result.gasToCover, quoteBlock, feeValues, tokenWeiPerEth),
  };
}

function executorVersionOf(
  args: Pick<SimulateL1OperationArgs, 'executorVersion' | 'legacyExecutor'>,
): OperationExecutorVersion {
  return args.executorVersion ?? (args.legacyExecutor ? 'legacy' : 'gas-to-cover');
}

function executeCall(
  version: OperationExecutorVersion,
  operation: SimulateL1OperationArgs['operation'],
  minPayout: bigint,
) {
  const { target, calldata, payoutToken } = operation;
  return version === 'legacy'
    ? ({
        abi: LEGACY_OPERATION_EXECUTOR_ABI,
        functionName: 'execute',
        args: [target, calldata, payoutToken, minPayout],
      } as const)
    : ({
        abi: OperationExecutorAbi,
        functionName: 'execute',
        args: [target, calldata, payoutToken, minPayout, 0n, 0n],
      } as const);
}

function baseFeeOf(block: L1OperationQuoteBlock): bigint {
  if (block.baseFeePerGas === null) {
    throw new Error(`L1 block ${block.number} has no base fee`);
  }
  return block.baseFeePerGas;
}
