import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { setEthUsdPrice, setNextL1BaseFee } from './test_utils/l1/gas.js';
import { FEED_ANSWER, feedAnswer } from './test_utils/l1/price_feed_stub.js';
import {
  INTRINSIC_TX_GAS,
  expectRelayerTransactionPaysItsGas,
  findRelayerTransactionHashes,
  gasCostInDAI,
  readRelayerTransaction,
} from './test_utils/l1/relayer_transaction.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';
import {
  type WithdrawalRelayer,
  depositToAlice,
  expectDeferred,
  startWithdrawalRelayer,
  withdrawWithBroadcast,
} from './test_utils/withdrawal_relayer.js';

const TIMEOUT = 600_000;

const GWEI = 10n ** 9n;
const TOKEN = 10n ** 18n;
const DEPOSIT_AMOUNT = 1_000n * TOKEN;
const PROVER_TIP = 70n * TOKEN;
const GAS_ROW_TIP = 10n * TOKEN;
const PROCESSOR_TIP_BELOW_FLOOR = 10n ** 15n;

const BOB_L1_RECIPIENT = EthAddress.fromString(`0x${'b0b'.padStart(40, '0')}`);

interface Scenario {
  name: string;
  baseFeeGwei: bigint;
  ethUsd: bigint;
  processorTip: bigint;
  expect: 'executed' | 'deferred' | 'deferred-then-executed';
  recover?: { baseFeeGwei?: bigint; ethUsd?: bigint };
}

const SCENARIOS: Scenario[] = [
  { name: 'quiet gas', baseFeeGwei: 1n, ethUsd: 2_000n, processorTip: GAS_ROW_TIP, expect: 'executed' },
  {
    name: 'gas spike',
    baseFeeGwei: 300n,
    ethUsd: 2_000n,
    processorTip: GAS_ROW_TIP,
    expect: 'deferred-then-executed',
    recover: { baseFeeGwei: 1n },
  },
  {
    name: 'ETH price rise',
    baseFeeGwei: 1n,
    ethUsd: 500_000n,
    processorTip: GAS_ROW_TIP,
    expect: 'deferred-then-executed',
    recover: { ethUsd: 2_000n },
  },
  {
    name: 'tip below the floor',
    baseFeeGwei: 1n,
    ethUsd: 2_000n,
    processorTip: PROCESSOR_TIP_BELOW_FLOOR,
    expect: 'deferred',
  },
];

describe('e2e_relayer_floor', () => {
  let rollupSetup: LightRollupSetup;
  let portal: Portal;
  let broadcaster: BroadcasterContract;
  let relayer: WithdrawalRelayer;
  const logger = getLogger();

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
    const { accounts, wallet } = rollupSetup.context;
    portal = await new PortalFactory(rollupSetup).deployPortal({
      mintAmount: BigInt(SCENARIOS.length) * DEPOSIT_AMOUNT,
    });
    ({ contract: broadcaster } = await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({
      from: accounts[0],
    }));
    relayer = await startWithdrawalRelayer(rollupSetup, portal, broadcaster);
  }, TIMEOUT);

  afterAll(async () => {
    await relayer?.stop();
    await rollupSetup?.teardown();
  });

  afterEach(async () => {
    await setEthUsdPrice(rollupSetup, FEED_ANSWER);
    await setNextL1BaseFee(rollupSetup, GWEI);
  });

  const balances = async () => ({
    recipient: await portal.getPublicTokenBalance(BOB_L1_RECIPIENT),
    relayer: await portal.getPublicTokenBalance(relayer.relayer),
    portal: await portal.getPortalBalance(),
  });

  const applyCondition = async ({ baseFeeGwei, ethUsd }: { baseFeeGwei?: bigint; ethUsd?: bigint }) => {
    if (ethUsd !== undefined) {
      await setEthUsdPrice(rollupSetup, feedAnswer(ethUsd));
    }
    if (baseFeeGwei !== undefined) {
      await setNextL1BaseFee(rollupSetup, baseFeeGwei * GWEI, { mine: true });
    }
  };

  it.each(SCENARIOS)(
    '$name: $expect',
    async scenario => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;

      await depositToAlice(rollupSetup, portal, DEPOSIT_AMOUNT);
      const before = await balances();
      const rowStartBlock = await l1Client.getBlockNumber();

      await applyCondition(scenario);
      const { operationId } = await withdrawWithBroadcast(rollupSetup, portal, broadcaster, {
        l1Recipient: BOB_L1_RECIPIENT,
        amount: DEPOSIT_AMOUNT,
        processorTip: scenario.processorTip,
        proverTip: PROVER_TIP,
      });

      let deferredAtBaseFee: bigint | undefined;
      if (scenario.expect !== 'executed') {
        await expectDeferred(relayer, operationId);
        expect(await balances()).toEqual(before);
        deferredAtBaseFee = (await l1Client.getBlock({ blockTag: 'latest' })).baseFeePerGas!;
        if (scenario.expect === 'deferred') {
          expect(gasCostInDAI(INTRINSIC_TX_GAS, deferredAtBaseFee, feedAnswer(scenario.ethUsd))).toBeGreaterThan(
            scenario.processorTip,
          );
          return;
        }
        await applyCondition(scenario.recover!);
      }

      await relayer.waitForOperation(operationId, row => row.status === 'executed');

      const hashes = await findRelayerTransactionHashes(l1Client, {
        token: portal.token.address,
        executor: relayer.executor,
        relayer: relayer.relayer,
        fromBlock: rowStartBlock + 1n,
      });
      expect(hashes).toHaveLength(1);
      const relayerTx = await readRelayerTransaction(l1Client, hashes[0], {
        token: portal.token.address,
        executor: relayer.executor,
        relayer: relayer.relayer,
        subsidy: portal.withdrawalSubsidyAddress,
      });
      const executedEthUsd = scenario.recover?.ethUsd ?? scenario.ethUsd;
      logger.info(
        `${scenario.name}: finalized at base fee ${relayerTx.baseFeePerGas} wei, priority fee ` +
          `${relayerTx.tx.maxPriorityFeePerGas} wei, ceiling ${relayerTx.tx.maxFeePerGas} wei, gas used ` +
          `${relayerTx.receipt.gasUsed}; payout ${relayerTx.payout}, requiredPayout ${relayerTx.requiredPayout}`,
      );
      expectRelayerTransactionPaysItsGas(relayerTx, relayer.relayer, feedAnswer(executedEthUsd));
      expect(relayerTx.payout).toBe(scenario.processorTip);
      expect(relayerTx.subsidyPaid).toBe(0n);
      if (deferredAtBaseFee !== undefined) {
        expect(gasCostInDAI(relayerTx.receipt.gasUsed, deferredAtBaseFee, feedAnswer(scenario.ethUsd))).toBeGreaterThan(
          scenario.processorTip,
        );
      }

      const after = await balances();
      expect(after.relayer - before.relayer).toBe(scenario.processorTip);
      expect(after.recipient - before.recipient).toBe(DEPOSIT_AMOUNT - scenario.processorTip - PROVER_TIP);
      expect(before.portal - after.portal).toBe(DEPOSIT_AMOUNT - PROVER_TIP);
    },
    TIMEOUT,
  );
});
