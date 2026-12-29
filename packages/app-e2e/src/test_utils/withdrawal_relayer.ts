import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import type { TxReceipt } from '@aztec-labs/stdlib/tx';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';

import type { BroadcasterContract } from '@obsidion/contracts';
import {
  DEFAULT_FLASHBOTS_BLOCK_RANGE,
  type PendingL1Operation,
  type SqliteStateStore,
} from '@obsidion/oxide-relayer/index.js';
import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { expect } from 'vitest';

import { getL1PrivateKey } from './l1/l1.js';
import type { Portal } from './portal/portal.js';
import { type RelayerDecision, RelayerHarness, relayerDeploymentFor } from './relayer_harness.js';
import type { AppRollupRoot } from './rollup/rollup_setup.js';

export const WITHDRAWAL_RELAYER_POLL_INTERVAL_MS = 5_000;

/**
 * A running production relayer that finalizes the withdrawals of one portal. Every read goes to the state of that
 * portal, also when the relayer is pinned to another deployment.
 */
export interface WithdrawalRelayer {
  /** The state of `portal`, the deployment under test. */
  store: SqliteStateStore;
  /** The relayer key's address, which receives the payouts. */
  relayer: EthAddress;
  executor: EthAddress;
  /** {@link RelayerHarness.waitForOperation} on {@link WithdrawalRelayer.store}. */
  waitForOperation(operationId: Hex, predicate?: (row: PendingL1Operation) => boolean): Promise<PendingL1Operation>;
  /** {@link RelayerHarness.waitForDecision} on {@link WithdrawalRelayer.store}. */
  waitForDecision(operationId: Hex, options?: { after?: number }): Promise<RelayerDecision>;
  stop(): Promise<void>;
}

/**
 * Starts a relayer that finalizes withdrawals from `portal` at the production profit floor. With `pinned`, the relayer
 * is pinned to that other deployment and finds `portal` as a historical manifest entry.
 */
export async function startWithdrawalRelayer(
  rollupSetup: AppRollupRoot,
  portal: Portal,
  broadcaster: BroadcasterContract,
  pinned?: { portal: Portal; broadcaster: BroadcasterContract },
): Promise<WithdrawalRelayer> {
  const relayerPrivateKey = getL1PrivateKey(9);
  // The relayer rebuilds the payloads itself, so it finalizes only withdrawals through the executor it knows: the
  // executor of each deployment.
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
    // Only the portal under test submits a withdrawal; the other worker stays idle.
    teeSigner: portal.signer,
    config: {
      readL1RpcUrl: getL1RpcUrl(rollupSetup),
      flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
      modes: ['l1-operations'],
      signer: { backend: 'env', privateKeyEnvVar: 'OXIDE_E2E_RELAYER_PRIVATE_KEY' },
      disableSubmission: false,
      // The production profit policy: the processor tip has to cover the relayer's own gas.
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

/**
 * Expects the relayer to defer `operationId` because its payout does not cover the gas: two consecutive quotes leave
 * it pending, short of the floor, with no attempt charged. So the relayer keeps the operation for a later, cheaper
 * block.
 */
export async function expectDeferred(relayer: WithdrawalRelayer, operationId: Hex): Promise<void> {
  expect(await relayer.waitForDecision(operationId)).toBe('unprofitable');
  expect(await relayer.store.getPendingL1Operation(operationId)).toMatchObject({
    status: 'pending',
    lastReason: 'unprofitable',
    attempts: 0,
  });
}

/**
 * The first account deposits `amount` into `portal` and stores the note on L2.
 */
export async function depositToAlice(rollupSetup: AppRollupRoot, portal: Portal, amount: bigint): Promise<void> {
  await depositAndStoreFor(rollupSetup, portal, rollupSetup.context.accounts[0], amount);
}

/** {@link depositToAlice} for the funded account `owner`. */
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

/**
 * The first account, or `withdrawal.from`, initiates a withdrawal of `amount` to `l1Recipient` and broadcasts the
 * finalization request as one L2 tx. The wallet builds the request after the TEE signs, and the relayer turns it into
 * `withdraw` calldata once the initiation's message is consumable.
 */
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
