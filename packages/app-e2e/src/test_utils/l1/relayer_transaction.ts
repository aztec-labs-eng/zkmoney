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

/** The gas of any L1 transaction, before its calldata and execution. */
export const INTRINSIC_TX_GAS = 21_000n;

/**
 * A relayer transaction: one call to `OperationExecutor.execute` that executes an L1 operation. Amounts are in the
 * payout token, an 18-decimal token pegged 1:1 to USD.
 */
export interface RelayerTransaction {
  receipt: TransactionReceipt;
  /** The transaction. It carries the fee ceiling and the priority fee that the relayer bid. */
  tx: Transaction;
  /** The base fee of the block that included the transaction. */
  baseFeePerGas: bigint;
  /** What the executor forwarded to the relayer. */
  payout: bigint;
  requiredPayout: bigint;
}

/** The relayer transactions in which `executor` paid `relayer` in `token`, from block `fromBlock` on. */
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

/** Reads the relayer transaction `hash`: its receipt, its fees and the payout to `relayer`. */
export async function readRelayerTransaction(
  l1Client: ExtendedViemWalletClient,
  hash: Hex,
  { token, executor, relayer }: { token: Address; executor: EthAddress; relayer: EthAddress },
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

  const payout = parseEventLogs({ abi: TestERC20Abi, eventName: 'Transfer', logs: receipt.logs })
    .filter(
      ({ address, args }) =>
        address.toLowerCase() === token.toLowerCase() &&
        args.from.toLowerCase() === executor.toString().toLowerCase() &&
        args.to.toLowerCase() === relayer.toString().toLowerCase(),
    )
    .reduce((total, { args }) => total + args.value, 0n);

  return {
    receipt,
    tx,
    baseFeePerGas: baseFeePerGas!,
    payout,
    requiredPayout: minPayout > gasCost ? minPayout : gasCost,
  };
}

/** What the gas of `relayerTx` cost the relayer, in the payout token, at the feed answer `ethUsdAnswer`. */
function gasCostOf({ receipt }: RelayerTransaction, ethUsdAnswer: bigint): bigint {
  return (receipt.gasUsed * receipt.effectiveGasPrice * ethUsdAnswer) / 10n ** BigInt(FEED_DECIMALS);
}

/** Expects `relayer` to have sent `relayerTx`, and its required payout to cover the gas that it paid. */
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

/** The cost of `gas` at `baseFeePerGas`, in DAI at the feed answer `ethUsdAnswer`. */
export function gasCostInDAI(gas: bigint, baseFeePerGas: bigint, ethUsdAnswer: bigint): bigint {
  return (gas * baseFeePerGas * ethUsdAnswer) / 10n ** BigInt(FEED_DECIMALS);
}
