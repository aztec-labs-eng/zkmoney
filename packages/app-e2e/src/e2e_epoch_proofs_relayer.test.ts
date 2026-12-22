import { AztecAddress, EthAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { retryUntil } from '@aztec-labs/foundation/retry';
import { createProverNodeAdminClient } from '@aztec-labs/stdlib/interfaces/server';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';

import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { DEFAULT_FLASHBOTS_BLOCK_RANGE } from '@obsidion/oxide-relayer/index.js';
import { privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { getL1PrivateKey } from './test_utils/l1/l1.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { RelayerHarness, relayerDeploymentFor } from './test_utils/relayer_harness.js';
import { RollupSetup } from './test_utils/rollup/rollup_setup.js';

const TIMEOUT = 900_000;

const DEPOSIT_AMOUNT = 2_000n * 10n ** 18n;
const WITHDRAW_AMOUNT = 500n * 10n ** 18n;
const PROVER_TIP = 15n * 10n ** 18n;
const TINY_PROVER_TIP = 10n ** 15n;
const SUBSIDY_PRICING = {
  withdrawalSubsidyStartPriceWei: 1_000n * 10n ** 9n,
  maxSubsidyPerWithdrawal: 1_000n,
  subsidyPerProverClaim: 0n,
};
const SUBSIDY_BUDGET = 1_000_000n;
const RELAYER_PRIVATE_KEY_ENV_VAR = 'OXIDE_E2E_EPOCH_PROOFS_RELAYER_PRIVATE_KEY';

const BOB_L1_RECIPIENT = EthAddress.fromString(`0x${'b0b'.padStart(40, '0')}`);

describe('e2e_epoch_proofs_relayer', () => {
  const logger = getLogger();
  const relayerPrivateKey = getL1PrivateKey(9);
  const relayerAddress = EthAddress.fromString(privateKeyToAccount(relayerPrivateKey).address);

  let rollupSetup: RollupSetup;
  let portal: Portal;
  let alice: AztecAddress;
  let relayer: RelayerHarness;
  let broadcaster: BroadcasterContract;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await RollupSetup.create({ accounts: { amount: 1 }, mode: 'prover', proverId: relayerAddress });
    [alice] = rollupSetup.context.accounts;
    portal = await new PortalFactory(rollupSetup).deployPortal({
      mintAmount: DEPOSIT_AMOUNT,
      subsidyPricing: SUBSIDY_PRICING,
      subsidyBudget: SUBSIDY_BUDGET,
    });

    const sharedSecretSalt = Fr.random();
    const { event } = await portal.deposit(alice, DEPOSIT_AMOUNT, sharedSecretSalt);
    await rollupSetup.makeInboxMessageConsumable(event!.messageKey);
    await portal.storeDeposit(alice, DEPOSIT_AMOUNT, sharedSecretSalt, event!.leafIndex);
    ({ contract: broadcaster } = await BroadcasterContract.deploy(
      rollupSetup.context.wallet,
      await getBroadcasterArtifact(),
    ).send({ from: alice }));

    relayer = await RelayerHarness.start({
      rollupSetup,
      tempDirPrefix: 'oxide-epoch-proofs-e2e-',
      relayerPrivateKey,
      teeSigner: portal.signer,
      serveProverNode: true,
      deployment: relayerDeploymentFor(portal, rollupSetup, { broadcaster: broadcaster.address.toString() }),
      config: {
        readL1RpcUrl: getL1RpcUrl(rollupSetup),
        flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
        modes: ['epoch-proofs'],
        signer: { backend: 'env', privateKeyEnvVar: RELAYER_PRIVATE_KEY_ENV_VAR },
        disableSubmission: false,
        allowUnprofitable: false,
      },
    });
  }, TIMEOUT);

  afterAll(async () => {
    await relayer?.stop();
    await rollupSetup?.teardown();
  });

  it(
    'proves a tipped withdrawal early, and claims only the prover tip that pays for its gas',
    async () => {
      const provenBefore = await rollupSetup.rollup.getProvenCheckpointNumber();
      await expect(createProverNodeAdminClient(relayer.proverNodeUrl!).getJobs()).rejects.toThrow(/Error 401/);

      logger.info(`Alice withdraws with proverTip=${TINY_PROVER_TIP} and proverTip=${PROVER_TIP} in one tx`);
      const { receipt } = await portal
        .withdrawOps(alice, BOB_L1_RECIPIENT, WITHDRAW_AMOUNT, 0n, TINY_PROVER_TIP, broadcaster)
        .withdrawOps(alice, BOB_L1_RECIPIENT, WITHDRAW_AMOUNT, 0n, PROVER_TIP, broadcaster)
        .submit(alice);

      const provenAfter = await retryUntil(
        async () => {
          relayer.assertHealthy();
          const proven = await rollupSetup.rollup.getProvenCheckpointNumber();
          return proven > provenBefore ? proven : undefined;
        },
        'the relayer starter proving the epoch prefix',
        300,
        2,
      );
      expect(await rollupSetup.rollup.getEpochNumberForCheckpoint(provenAfter)).toBe(
        await rollupSetup.rollup.getCurrentEpochNumber(),
      );
      await rollupSetup.assertReceiptProven(receipt);

      const firstProver = await rollupSetup.rollup.getContract().read.getFirstProvenBy([BigInt(provenAfter)]);
      expect(firstProver.toLowerCase()).toBe(relayerAddress.toString().toLowerCase());

      await retryUntil(
        async () => {
          relayer.assertHealthy();
          return (await portal.getPublicTokenBalance(relayerAddress)) > 0n ? true : undefined;
        },
        'the relayer collecting its prover tip',
        600,
        2,
      );
      expect(await portal.getPublicTokenBalance(relayerAddress)).toBe(PROVER_TIP);
      expect(await portal.getPortalBalance()).toBe(DEPOSIT_AMOUNT - PROVER_TIP);
    },
    TIMEOUT,
  );
});
