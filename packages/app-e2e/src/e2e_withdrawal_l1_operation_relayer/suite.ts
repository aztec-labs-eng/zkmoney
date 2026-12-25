import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { sleep } from '@aztec-labs/foundation/sleep';
import { ExecutionPayload } from '@aztec-labs/stdlib/tx';

import type { WithdrawOperation } from '@oxide/oxide-client/l2_operations.js';

import { broadcastL1OperationBatch } from '@obsidion/app-client/broadcaster.js';
import { buildPlainWithdrawal } from '@obsidion/app-client/executors/plain_withdrawal_executor.js';
import {
  buildFinalizationRequestOperation,
  finalizationRequestOf,
} from '@obsidion/app-client/withdrawal_finalization_request.js';
import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { FinalizationRequestSource } from '@obsidion/oxide-relayer/prover/finalization_request_source.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { setEthUsdPrice } from '../test_utils/l1/gas.js';
import { FEED_ANSWER, feedAnswer } from '../test_utils/l1/price_feed_stub.js';
import type { Portal } from '../test_utils/portal/portal.js';
import { PortalFactory } from '../test_utils/portal/portal_factory.js';
import { LightRollupSetup } from '../test_utils/rollup/light_rollup_setup.js';
import {
  WITHDRAWAL_RELAYER_POLL_INTERVAL_MS,
  depositToAlice,
  expectDeferred,
  startWithdrawalRelayer,
  withdrawWithBroadcast,
} from '../test_utils/withdrawal_relayer.js';

const TIMEOUT = 600_000;

const DEPOSIT_AMOUNT = 1_000n * 10n ** 18n;
// Both tips are nonzero, so a tip dropped or applied at the wrong stage shows in the balance assertions. The
// processor tip is the relayer's payout and clears the gas-priced `minPayout` at the stubbed 2000 USD/ETH feed.
const PROCESSOR_TIP = 100n * 10n ** 18n;
const PROVER_TIP = 70n * 10n ** 18n;
/** An ETH/USD price at which the gas of a finalization costs more than {@link PROCESSOR_TIP}. */
const GAS_ABOVE_TIP_ETH_USD = 5_000_000n;

const BOB_L1_RECIPIENT = EthAddress.fromString(`0x${'b0b'.padStart(40, '0')}`);

type DeploymentMode = 'current' | 'historical';

/**
 * Registers the suite for the deployment modes in `modes`. Each shard file calls this with one mode, so CI runs the
 * shards in parallel. Each shard creates its own rollup.
 */
export function describeWithdrawalL1OperationRelayer(name: string, modes: readonly DeploymentMode[]): void {
  describe(name, () => {
    let rollupSetup: LightRollupSetup;
    const logger = getLogger();

    vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

    beforeAll(async () => {
      rollupSetup = await LightRollupSetup.start();
    }, TIMEOUT);

    afterAll(() => rollupSetup.teardown());

    /** A portal and broadcaster to withdraw from, and the deployment the relayer is pinned to in `mode`. */
    const deploy = async (mode: DeploymentMode) => {
      const { accounts, wallet } = rollupSetup.context;
      const portal = await new PortalFactory(rollupSetup).deployPortal({ mintAmount: DEPOSIT_AMOUNT });
      const { contract: broadcaster } = await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({
        from: accounts[0],
      });
      const pinned =
        mode === 'current'
          ? undefined
          : {
              portal: await new PortalFactory(rollupSetup).deployPortal(),
              broadcaster: (
                await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({ from: accounts[0] })
              ).contract,
            };
      return { portal, broadcaster, pinned };
    };

    /**
     * Alice withdraws `amount` to Bob `count` times in one L2 tx, whose one Broadcaster call carries every finalization
     * request. `submit` asks each withdrawal in turn for a call of its own: the last one gives the batch call, and the
     * others give none.
     */
    const withdrawInOneTx = async (portal: Portal, broadcaster: BroadcasterContract, amount: bigint, count: number) => {
      const alice = rollupSetup.context.accounts[0];
      const params = {
        broadcaster,
        portal: portal.portal.address,
        payoutToken: EthAddress.fromString(portal.token.address),
      };
      type RequestCall = NonNullable<WithdrawOperation['buildFinalizationRequestCall']>;
      const requests: BroadcastL1Operation[] = [];
      const requestCall =
        (index: number): RequestCall =>
        data => {
          requests[index] = buildFinalizationRequestOperation(params, data);
          return index === count - 1
            ? broadcastL1OperationBatch(broadcaster, requests)
            : (ExecutionPayload.empty() as unknown as ReturnType<RequestCall>);
        };
      const operations = Array.from({ length: count }, (_, index) => ({
        ...buildPlainWithdrawal({
          from: alice,
          executor: portal.plainWithdrawalExecutor,
          recipient: BOB_L1_RECIPIENT,
          relayerTip: PROCESSOR_TIP,
          amount,
          proverTip: PROVER_TIP,
        }),
        buildFinalizationRequestCall: requestCall(index),
      }));
      const { receipt, withdrawals } = await portal.prebuiltOps(...operations).submit(alice);
      return {
        txHash: receipt.txHash,
        operationIds: withdrawals.map(
          ({ finalizationData }) => finalizationRequestOf(params, finalizationData, receipt.txHash).operationId,
        ),
      };
    };

    it.each(modes)(
      'finalizes a %s withdrawal while pinned to the current deployment',
      async mode => {
        const { portal, broadcaster, pinned } = await deploy(mode);
        const { relayer, executor, waitForOperation, stop } = await startWithdrawalRelayer(
          rollupSetup,
          portal,
          broadcaster,
          pinned,
        );
        try {
          logger.info('Alice deposits');
          await depositToAlice(rollupSetup, portal, DEPOSIT_AMOUNT);

          logger.info('Alice submits the initiation + finalization request broadcast as one L2 tx');
          const { operationId, broadcastCalldata } = await withdrawWithBroadcast(rollupSetup, portal, broadcaster, {
            l1Recipient: BOB_L1_RECIPIENT,
            amount: DEPOSIT_AMOUNT,
            processorTip: PROCESSOR_TIP,
            proverTip: PROVER_TIP,
          });
          const discovered = await waitForOperation(operationId);
          expect(discovered.target.equals(portal.portal.address)).toBe(true);
          expect(discovered.calldata.equals(broadcastCalldata)).toBe(true);
          expect(discovered.condition).toEqual(L1OperationCondition.messageInOutbox());

          await waitForOperation(operationId, row => row.status === 'executed');

          await sleep(2 * WITHDRAWAL_RELAYER_POLL_INTERVAL_MS);
          // The portal paid Bob the net, the executor swept the processor tip to the relayer key, and the prover
          // tip stayed behind for the prover claim.
          expect(await portal.getPublicTokenBalance(BOB_L1_RECIPIENT)).toBe(
            DEPOSIT_AMOUNT - PROCESSOR_TIP - PROVER_TIP,
          );
          expect(await portal.getPublicTokenBalance(relayer)).toBe(PROCESSOR_TIP);
          expect(await portal.getPublicTokenBalance(executor)).toBe(0n);
          expect(await portal.getPublicTokenBalance(portal.portal.address)).toBe(PROVER_TIP);
          logger.info(`Withdrawal finalized; relayer ${relayer} earned ${PROCESSOR_TIP}`);
        } finally {
          await stop();
        }
      },
      TIMEOUT,
    );

    it.each(modes.flatMap(mode => [1, 2, 3].map(count => [count, mode] as const)))(
      'finalizes %i %s withdrawals that one transaction requests in one call',
      async (count, mode) => {
        const { portal, broadcaster, pinned } = await deploy(mode);
        const { relayer, waitForOperation, stop } = await startWithdrawalRelayer(
          rollupSetup,
          portal,
          broadcaster,
          pinned,
        );
        try {
          const amount = DEPOSIT_AMOUNT / BigInt(count);
          for (let i = 0; i < count; i++) {
            await depositToAlice(rollupSetup, portal, amount);
          }

          const { txHash, operationIds } = await withdrawInOneTx(portal, broadcaster, amount, count);

          expect(new Set(operationIds).size).toBe(count);
          const requests = await new FinalizationRequestSource(
            rollupSetup.context.aztecNode,
            portal.portalDomain,
            broadcaster.address,
          ).requestsFor(txHash);
          expect(requests.map(({ withdrawalIndex }) => withdrawalIndex)).toEqual([...operationIds.keys()]);
          for (const operationId of operationIds) {
            await waitForOperation(operationId, row => row.status === 'executed');
          }
          const releases = BigInt(count);
          expect(await portal.getPublicTokenBalance(BOB_L1_RECIPIENT)).toBe(
            releases * (amount - PROCESSOR_TIP - PROVER_TIP),
          );
          expect(await portal.getPublicTokenBalance(relayer)).toBe(releases * PROCESSOR_TIP);
          expect(await portal.getPublicTokenBalance(portal.portal.address)).toBe(releases * PROVER_TIP);
        } finally {
          await stop();
        }
      },
      TIMEOUT,
    );

    it.each(modes)(
      'finalizes a %s withdrawal it deferred until the node pruned the initiation block',
      async mode => {
        const { portal, broadcaster, pinned } = await deploy(mode);
        const relayer = await startWithdrawalRelayer(rollupSetup, portal, broadcaster, pinned);
        try {
          await depositToAlice(rollupSetup, portal, DEPOSIT_AMOUNT);
          // The light node proves the initiation when it seals it, so the relayer quotes the withdrawal at once.
          logger.info('The ETH price rises, so the relayer defers the withdrawal');
          await setEthUsdPrice(rollupSetup, feedAnswer(GAS_ABOVE_TIP_ETH_USD));
          const { operationId, receipt } = await withdrawWithBroadcast(rollupSetup, portal, broadcaster, {
            l1Recipient: BOB_L1_RECIPIENT,
            amount: DEPOSIT_AMOUNT,
            processorTip: PROCESSOR_TIP,
            proverTip: PROVER_TIP,
          });
          await expectDeferred(relayer, operationId);

          logger.info('The node prunes the initiation block while the relayer waits for cheaper gas');
          await rollupSetup.pruneWorldStateHistoryPast(receipt.blockNumber!);
          await setEthUsdPrice(rollupSetup, FEED_ANSWER);

          await relayer.waitForOperation(operationId, row => row.status === 'executed');
          expect(await portal.getPublicTokenBalance(BOB_L1_RECIPIENT)).toBe(
            DEPOSIT_AMOUNT - PROCESSOR_TIP - PROVER_TIP,
          );
        } finally {
          await setEthUsdPrice(rollupSetup, FEED_ANSWER);
          await relayer.stop();
        }
      },
      TIMEOUT,
    );
  });
}
