import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import type { TxReceipt } from '@aztec-labs/stdlib/tx';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';

import type { BroadcasterContract } from '@obsidion/contracts';
import { MAX_PRIORITY_FEE_WEI } from '@obsidion/core/constants';
import { PlainWithdrawalSubsidyAbi } from '@obsidion/l1-contracts/abis/PlainWithdrawalSubsidy.js';
import { StablecoinWithdrawalSubsidyAbi } from '@obsidion/l1-contracts/abis/StablecoinWithdrawalSubsidy.js';
import {
  DEFAULT_FLASHBOTS_BLOCK_RANGE,
  type PendingL1Operation,
  type SqliteStateStore,
} from '@obsidion/oxide-relayer/index.js';
import { type Address, type Hex, getContract } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { expect } from 'vitest';

import { getL1PrivateKey } from './l1/l1.js';
import { FEED_DECIMALS } from './l1/price_feed_stub.js';
import type { RelayerTransaction } from './l1/relayer_transaction.js';
import type { Portal } from './portal/portal.js';
import { type RelayerDecision, RelayerHarness, relayerDeploymentFor } from './relayer_harness.js';
import type { AppRollupRoot } from './rollup/rollup_setup.js';

export const WITHDRAWAL_RELAYER_POLL_INTERVAL_MS = 5_000;

export const EXIT_FLOW = {
  withdrawal: 0,
  frozenNotesRefund: 1,
  frozenDepositsRefund: 2,
  unprocessedDepositRefund: 3,
} as const;

export type ExitFlow = (typeof EXIT_FLOW)[keyof typeof EXIT_FLOW];

export interface WithdrawalRelayer {
  store: SqliteStateStore;
  relayer: EthAddress;
  executor: EthAddress;
  waitForOperation(operationId: Hex, predicate?: (row: PendingL1Operation) => boolean): Promise<PendingL1Operation>;
  waitForDecision(operationId: Hex, options?: { after?: number }): Promise<RelayerDecision>;
  stop(): Promise<void>;
}

export async function startWithdrawalRelayer(
  rollupSetup: AppRollupRoot,
  portal: Portal,
  broadcaster: BroadcasterContract,
  pinned?: { portal: Portal; broadcaster: BroadcasterContract },
): Promise<WithdrawalRelayer> {
  const relayerPrivateKey = getL1PrivateKey(9);
  const deploymentOf = (deploymentPortal: Portal, deploymentBroadcaster: BroadcasterContract, label: string) =>
    relayerDeploymentFor(deploymentPortal, rollupSetup, {
      label,
      broadcaster: deploymentBroadcaster.address.toString(),
      operationExecutor: deploymentPortal.operationExecutorAddress.toString(),
    });
  const harness = await RelayerHarness.start({
    rollupSetup,
    tempDirPrefix: 'oxide-relayer-withdrawal-l1-op-e2e-',
    relayerPrivateKey,
    deployment: deploymentOf(pinned?.portal ?? portal, pinned?.broadcaster ?? broadcaster, 'local'),
    historical: pinned ? [deploymentOf(portal, broadcaster, 'historical')] : [],
    teeSigner: portal.signer,
    config: {
      readL1RpcUrl: getL1RpcUrl(rollupSetup),
      flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
      modes: ['l1-operations'],
      signer: { backend: 'env', privateKeyEnvVar: 'OXIDE_E2E_RELAYER_PRIVATE_KEY' },
      disableSubmission: false,
      allowUnprofitable: false,
      l1OperationsPollIntervalMs: WITHDRAWAL_RELAYER_POLL_INTERVAL_MS,
      l1OperationsSubmission: { retryBackoffMs: 0, maxPendingAgeMs: 48 * 60 * 60_000 },
    },
  });
  const store = pinned ? harness.historicalStores[0] : harness.store;
  return {
    store,
    relayer: EthAddress.fromString(privateKeyToAccount(relayerPrivateKey).address),
    executor: portal.operationExecutorAddress,
    waitForOperation: (operationId, predicate) => harness.waitForOperation(operationId, predicate, store),
    waitForDecision: (operationId, options) => harness.waitForDecision(operationId, { ...options, store }),
    stop: () => harness.stop(),
  };
}

export async function expectDeferred(relayer: WithdrawalRelayer, operationId: Hex): Promise<void> {
  expect(await relayer.waitForDecision(operationId)).toBe('unprofitable');
  expect(await relayer.store.getPendingL1Operation(operationId)).toMatchObject({
    status: 'pending',
    lastReason: 'unprofitable',
    attempts: 0,
  });
}

export async function expectWithdrawalSubsidyWithinGas(
  l1Client: ExtendedViemWalletClient,
  portal: Portal,
  relayerTx: RelayerTransaction,
  ethUsdAnswer: bigint,
  flow: ExitFlow = EXIT_FLOW.withdrawal,
): Promise<void> {
  const subsidy = getContract({
    address: portal.withdrawalSubsidyAddress.toString() as Address,
    abi: PlainWithdrawalSubsidyAbi,
    client: l1Client,
  });
  const [startPrice] = await subsidy.read.$flowPricing([flow]);

  const { effectiveGasPrice, gasUsed } = relayerTx.receipt;
  const cappedGasPrice =
    effectiveGasPrice < relayerTx.baseFeePerGas + MAX_PRIORITY_FEE_WEI
      ? effectiveGasPrice
      : relayerTx.baseFeePerGas + MAX_PRIORITY_FEE_WEI;
  const pricedGasPrice = cappedGasPrice > startPrice ? cappedGasPrice - startPrice : 0n;
  expect(relayerTx.subsidyPaid).toBeLessThanOrEqual(
    (gasUsed * pricedGasPrice * ethUsdAnswer) / 10n ** BigInt(FEED_DECIMALS),
  );
}

const EXIT_PRICING_TOLERANCE_GAS = 2_000n;

export async function expectStablecoinWithdrawalSubsidyMetersGas(
  l1Client: ExtendedViemWalletClient,
  portal: Portal,
  relayerTx: RelayerTransaction,
  ethUsdAnswer: bigint,
): Promise<void> {
  const subsidy = getContract({
    address: portal.stablecoinWithdrawalExecutor.subsidy.toString() as Address,
    abi: StablecoinWithdrawalSubsidyAbi,
    client: l1Client,
  });
  const [startPrice] = await subsidy.read.$pricing();

  const { effectiveGasPrice, gasUsed } = relayerTx.receipt;
  const cappedGasPrice =
    effectiveGasPrice < relayerTx.baseFeePerGas + MAX_PRIORITY_FEE_WEI
      ? effectiveGasPrice
      : relayerTx.baseFeePerGas + MAX_PRIORITY_FEE_WEI;
  const pricedGasPrice = cappedGasPrice > startPrice ? cappedGasPrice - startPrice : 0n;
  const priceGas = (gas: bigint) => (gas * pricedGasPrice * ethUsdAnswer) / 10n ** BigInt(FEED_DECIMALS);
  expect(relayerTx.subsidyPaid).toBeLessThanOrEqual(priceGas(gasUsed));
  expect(relayerTx.subsidyPaid).toBeGreaterThanOrEqual(priceGas(gasUsed - EXIT_PRICING_TOLERANCE_GAS));
}

export async function depositToAlice(rollupSetup: AppRollupRoot, portal: Portal, amount: bigint): Promise<void> {
  await depositAndStoreFor(rollupSetup, portal, rollupSetup.context.accounts[0], amount);
}

export async function depositAndStoreFor(
  rollupSetup: AppRollupRoot,
  portal: Portal,
  owner: AztecAddress,
  amount: bigint,
): Promise<void> {
  const sharedSecretSalt = Fr.random();
  const { event } = await portal.deposit(owner, amount, sharedSecretSalt);
  const { leafIndex: messageLeafIndex, messageKey } = event!;
  await rollupSetup.makeInboxMessageConsumable(messageKey);
  await portal.storeDeposit(owner, amount, sharedSecretSalt, messageLeafIndex);
}

export async function withdrawWithBroadcast(
  rollupSetup: AppRollupRoot,
  portal: Portal,
  broadcaster: BroadcasterContract,
  withdrawal: {
    from?: AztecAddress;
    l1Recipient: EthAddress;
    amount: bigint;
    processorTip: bigint;
    proverTip: bigint;
    executor?: 'plain' | 'stablecoin';
  },
): Promise<{ operationId: Hex; broadcastCalldata: Buffer; receipt: TxReceipt }> {
  const alice = withdrawal.from ?? rollupSetup.context.accounts[0];
  const stage = withdrawal.executor === 'stablecoin' ? portal.stablecoinWithdrawalOps : portal.withdrawOps;
  const { receipt, withdrawals } = await stage
    .call(
      portal,
      alice,
      withdrawal.l1Recipient,
      withdrawal.amount,
      withdrawal.processorTip,
      withdrawal.proverTip,
      broadcaster,
    )
    .submit(alice);
  const { operation, operationId } = withdrawals[0].finalizationRequest!;
  return { operationId, broadcastCalldata: operation.calldata, receipt };
}
