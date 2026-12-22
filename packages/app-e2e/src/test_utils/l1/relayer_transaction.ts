import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import type { EthAddress } from '@aztec-labs/foundation/eth-address';

import { TestERC20Abi } from '@oxide/l1-contracts';

import { gasCostInToken } from '@obsidion/app-client/l1_operation_quote.js';
import { OperationExecutorAbi } from '@obsidion/l1-contracts/abis/OperationExecutor.js';
import {
  type Address,
  type Hex,
  type Transaction,
  type TransactionReceipt,
  decodeFunctionData,
  parseEventLogs,
} from 'viem';
import { expect } from 'vitest';

import { FEED_DECIMALS } from './price_feed_stub.js';

export const INTRINSIC_TX_GAS = 21_000n;

export interface RelayerTransaction {
  receipt: TransactionReceipt;
  tx: Transaction;
  baseFeePerGas: bigint;
  payout: bigint;
  subsidyPaid: bigint;
  requiredPayout: bigint;
  gasToCover: bigint;
  tokenWeiPerEth: bigint;
}

export async function findRelayerTransactionHashes(
  l1Client: ExtendedViemWalletClient,
  {
    token,
    executor,
    relayer,
    fromBlock,
  }: { token: Address; executor: EthAddress; relayer: EthAddress; fromBlock: bigint },
): Promise<Hex[]> {
  const payouts = await l1Client.getContractEvents({
    address: token,
    abi: TestERC20Abi,
    eventName: 'Transfer',
    args: { from: executor.toString() as Address, to: relayer.toString() as Address },
    fromBlock,
  });
  return payouts.map(({ transactionHash }) => transactionHash);
}

export async function readRelayerTransaction(
  l1Client: ExtendedViemWalletClient,
  hash: Hex,
  {
    token,
    executor,
    relayer,
    subsidy,
  }: { token: Address; executor: EthAddress; relayer: EthAddress; subsidy?: EthAddress },
): Promise<RelayerTransaction> {
  const receipt = await l1Client.getTransactionReceipt({ hash });
  const tx = await l1Client.getTransaction({ hash });
  const { baseFeePerGas } = await l1Client.getBlock({ blockNumber: receipt.blockNumber });

  const { functionName, args } = decodeFunctionData({ abi: OperationExecutorAbi, data: tx.input });
  if (functionName !== 'execute') {
    throw new Error(`relayer transaction ${hash} calls ${functionName}, not execute`);
  }
  const [, , , minPayout, gasToCover, tokenWeiPerEth] = args;
  const gasCost = gasCostInToken(gasToCover, receipt.effectiveGasPrice, tokenWeiPerEth);

  const transfers = parseEventLogs({ abi: TestERC20Abi, eventName: 'Transfer', logs: receipt.logs }).filter(
    log => log.address.toLowerCase() === token.toLowerCase(),
  );
  const sum = (from: EthAddress, to: EthAddress) =>
    transfers
      .filter(
        ({ args }) =>
          args.from.toLowerCase() === from.toString().toLowerCase() &&
          args.to.toLowerCase() === to.toString().toLowerCase(),
      )
      .reduce((total, { args }) => total + args.value, 0n);

  return {
    receipt,
    tx,
    baseFeePerGas: baseFeePerGas!,
    payout: sum(executor, relayer),
    subsidyPaid: subsidy ? sum(subsidy, executor) : 0n,
    requiredPayout: minPayout > gasCost ? minPayout : gasCost,
    gasToCover,
    tokenWeiPerEth,
  };
}

export function gasCostOf({ receipt }: RelayerTransaction, ethUsdAnswer: bigint): bigint {
  return (receipt.gasUsed * receipt.effectiveGasPrice * ethUsdAnswer) / 10n ** BigInt(FEED_DECIMALS);
}

export function expectRelayerTransactionPaysItsGas(
  relayerTx: RelayerTransaction,
  relayer: EthAddress,
  ethUsdAnswer: bigint,
): void {
  expect(relayerTx.receipt.status).toBe('success');
  expect(relayerTx.receipt.from.toLowerCase()).toBe(relayer.toString().toLowerCase());
  expect(relayerTx.requiredPayout).toBeGreaterThanOrEqual(gasCostOf(relayerTx, ethUsdAnswer));
  expect(relayerTx.payout).toBeGreaterThanOrEqual(relayerTx.requiredPayout);
}

export function gasCostInDAI(gas: bigint, baseFeePerGas: bigint, ethUsdAnswer: bigint): bigint {
  return (gas * baseFeePerGas * ethUsdAnswer) / 10n ** BigInt(FEED_DECIMALS);
}
