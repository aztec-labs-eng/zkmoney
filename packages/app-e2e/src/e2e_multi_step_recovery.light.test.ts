import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Buffer32 } from '@aztec-labs/foundation/buffer';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { getArchiveRootForReceipt } from '@oxide/end-to-end/dest/src/test_utils/rollup/rollup_setup.js';
import { buildWithdrawArgs } from '@oxide/oxide-client/atlatl/withdrawal_finalization.js';

import { buildMultiStepWithdrawal } from '@obsidion/app-client/executors/multi_step_withdrawal.js';
import { MultiStepExecutorAbi, MultiStepExecutorBytecode } from '@obsidion/l1-contracts/artifacts.js';
import { encodeExecutorRelayerPayload } from '@obsidion/l1-contracts/executor.js';
import { encodeMultiStepRecover, multiStepRecoveryDigest } from '@obsidion/l1-contracts/multi_step/index.js';
import type { Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { deploy, waitForL1 } from './test_utils/l1/l1.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';

const TIMEOUT = 600_000;

const AMOUNT = 1_000n * 10n ** 18n;
const PROVER_TIP = 70n * 10n ** 18n;
/** Seconds the recovery signature stays valid. */
const RECOVERY_WINDOW = 3600n;
const RECOVERY_RECIPIENT = EthAddress.fromString(`0x${'5afe'.padStart(40, '0')}`);
const REMAINDER_RECIPIENT = EthAddress.fromString(`0x${'b0b'.padStart(40, '0')}`);

describe('e2e_multi_step_recovery', () => {
  let rollupSetup: LightRollupSetup;
  let portal: Portal;
  let alice: AztecAddress;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
    [alice] = rollupSetup.context.accounts;
    portal = await new PortalFactory(rollupSetup).deployPortal({ mintAmount: AMOUNT });
  }, TIMEOUT);

  afterAll(() => rollupSetup.teardown());

  it(
    'recovers a withdrawal instead of running its route, to the recipient the recovery account signs for',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const executor = await deploy(l1Client, MultiStepExecutorAbi, MultiStepExecutorBytecode);
      const recoveryAccount = privateKeyToAccount(generatePrivateKey());
      await portal.depositAndStore(alice, AMOUNT);

      // Alice wants to withdraw to Bob through the executor, with no steps in the route.
      const compiledRoute = { remainderRecipient: REMAINDER_RECIPIENT.toString() as Address, transfers: [], steps: [] };
      const { operation, recoverySalt } = buildMultiStepWithdrawal({
        from: alice,
        executor: EthAddress.fromString(executor),
        amount: AMOUNT,
        proverTip: PROVER_TIP,
        relayerTip: 0n,
        feePoolCut: { amount: 0n, beneficiary: EthAddress.ZERO },
        compiledRoute,
        recoveryAccount: EthAddress.fromString(recoveryAccount.address),
      });
      const initiation = await portal.prebuiltOps(operation).submit(alice);
      await rollupSetup.waitForReceiptProven(initiation.receipt);

      // The portal's withdraw arguments, as a finalization would send them. `recover` takes the same.
      const args = await buildWithdrawArgs(portal.l1Context(), {
        withdrawal: initiation.withdrawals[0],
        archiveRoot: await getArchiveRootForReceipt(rollupSetup, initiation.receipt),
        relayerPayload: encodeExecutorRelayerPayload({ tipRecipient: EthAddress.ZERO }),
      });

      // The recovery account signs the digest with personal_sign, and anyone sends recover.
      const block = await l1Client.getBlock();
      const deadline = block.timestamp + RECOVERY_WINDOW;
      const recipient = RECOVERY_RECIPIENT.toString() as Address;
      const digest = multiStepRecoveryDigest({
        executor,
        chainId: BigInt(l1Client.chain.id),
        withdrawalId: args.withdrawalId,
        recipient,
        deadline,
      });
      const signature = await recoveryAccount.signMessage({ message: { raw: digest } });
      const recoverTx = await l1Client.sendTransaction({
        to: executor,
        data: encodeMultiStepRecover({
          portal: portal.portal.address.toString() as Address,
          args,
          recoverySalt: recoverySalt.toString(),
          account: recoveryAccount.address,
          signature,
          recipient,
          deadline,
        }),
      });
      await waitForL1(l1Client, recoverTx);

      // The signed recipient gets the funds, and the route never ran.
      expect(await portal.getPublicTokenBalance(RECOVERY_RECIPIENT)).toBe(AMOUNT - PROVER_TIP);
      expect(await portal.getPublicTokenBalance(REMAINDER_RECIPIENT)).toBe(0n);
      expect(await portal.getPublicTokenBalance(EthAddress.fromString(executor))).toBe(0n);
      expect(await portal.getPortalBalance()).toBe(PROVER_TIP);
      expect(await portal.portal.isWithdrawalSpent(Buffer32.fromString(args.withdrawalId))).toBe(true);
    },
    TIMEOUT,
  );
});
