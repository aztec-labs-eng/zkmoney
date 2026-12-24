import { type AztecAddress, CompleteAddress, EthAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';

import {
  findPasskeyTestAccount,
  passkeyRefundRecipient,
} from '@oxide/end-to-end/dest/src/test_utils/rollup/passkey_accounts.js';
import { OxidePortalAbi } from '@oxide/l1-contracts';
import { type ArchiveRef, resolveFreezeArchive } from '@oxide/oxide-client/archive_ref.js';
import {
  buildRefundFrozenDepositsCalldata,
  buildRefundFrozenNotesCalldata,
  buildRefundUnprocessedDepositCalldata,
} from '@oxide/oxide-client/atlatl/index.js';
import {
  type DepositRefundCandidate,
  type DepositRefundEligibility,
  type DepositRefundKind,
  classifyDepositRefund,
} from '@oxide/oxide-client/deposit_refund_eligibility.js';
import { getRefundableFrozenNotes } from '@oxide/oxide-client/frozen_notes.js';
import type { DepositResult } from '@oxide/oxide-client/l1_operations.js';
import { signMigrationOf } from '@oxide/oxide-client/sign_migration.js';

import type { FrozenRefundKind } from '@obsidion/core/types';
import { migrationRefundGasLimit } from '@obsidion/sdk';
import { type Address, type Hex, decodeFunctionData, hexToBigInt, toHex } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Portal, payoutExecutorCall } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { RelayHarness } from './test_utils/relay/relay_harness.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';

const TIMEOUT = 300_000;
const REFUND_AMOUNT = 1_000n * 10n ** 18n;
const TOTAL_PORTAL_BALANCE = 3n * REFUND_AMOUNT;
// bb's optimized verifier reverts from assembly with the selector of its error and declares no errors in its ABI, so
// viem cannot name a verifier refusal. A check matches the error name or its selector.
const VALUE_GE_FIELD_ORDER = /ValueGeFieldOrder|0x20a33589/;

type RefundKind = 'frozen notes' | 'frozen deposit' | 'unprocessed deposit';
/** The note deposit is spent on L2 before the freeze. */
type DepositName = 'note deposit' | 'frozen deposit' | 'unprocessed deposit';

/** The wallet's name of each refund, which gives the gas limit of its relay. */
const WALLET_KIND: Record<RefundKind, FrozenRefundKind> = {
  'frozen notes': 'note',
  'frozen deposit': 'frozen-deposit',
  'unprocessed deposit': 'unprocessed-deposit',
};

interface RequestedRefund {
  kind: RefundKind;
  requestId: Hex;
  recipient: EthAddress;
  calldata: Hex;
}

/** The nullifier plus the BN254 modulus: a different bytes32, but the same field element. */
function aliasedByTheModulus(nullifier: Hex): Hex {
  return toHex(hexToBigInt(nullifier) + Fr.MODULUS, { size: 32 });
}

// A frozen portal's refunds to L1 addresses. Each one is a relay of the portal's refund call, which pays its recipient
// whole. `inter_rollup.migration.ts` tests refunds into a destination portal.
describe('e2e_frozen_refunds', () => {
  let rollupSetup: LightRollupSetup;
  let portal: Portal;
  let relay: RelayHarness | undefined;
  const refunds = new Map<RefundKind, RequestedRefund>();
  const deposits = new Map<DepositName, DepositRefundCandidate>();
  let freezeArchive: ArchiveRef;
  const eligibilityAfterFreeze = new Map<DepositName, DepositRefundEligibility>();
  const logger = getLogger();

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start({ accounts: { amount: 4 } });
    logger.info('Rollup setup complete');
    const { accounts, aztecNode, deployL1ContractsValues } = rollupSetup.context;
    const [alice, bob, carol, dave] = accounts;
    const { l1Client } = deployL1ContractsValues;
    const factory = new PortalFactory(rollupSetup);

    portal = await factory.deployPortal({ mintAmount: TOTAL_PORTAL_BALANCE });
    logger.info('Portal deployment complete');

    logger.info('Creating a frozen note and an absorbed, unspent deposit');
    const noteDepositSecret = Fr.random();
    const frozenDepositSecret = Fr.random();
    const noteDeposit = await portal.deposit(alice, REFUND_AMOUNT, noteDepositSecret);
    const frozenDeposit = await portal.deposit(carol, REFUND_AMOUNT, frozenDepositSecret);
    await rollupSetup.makeInboxMessageConsumable(noteDeposit.event!.messageKey, frozenDeposit.event!.messageKey);
    await portal.storeDeposit(alice, REFUND_AMOUNT, noteDepositSecret, noteDeposit.event!.leafIndex);
    const materializeReceipt = await portal.transfer(alice, bob, REFUND_AMOUNT);
    await rollupSetup.waitForReceiptProven(materializeReceipt);
    logger.info('Frozen-note and frozen-deposit state complete');

    // The light node proves each block when it seals it, so an unprocessed deposit is one that no L2 block takes in
    // before the freeze: the tree of the freeze archive does not hold its message.
    logger.info('Creating a deposit that no L2 block takes in before the freeze');
    const unprocessedDepositSecret = Fr.random();
    const unprocessedDeposit = await portal.deposit(dave, REFUND_AMOUNT, unprocessedDepositSecret);
    logger.info('Unprocessed-deposit state complete');

    await portal.freeze();
    logger.info('Portal freeze complete');
    // The portal reads its record of an unprocessed deposit at the finalized L1 block. The L1 sim finalizes a block two
    // epochs of slots after it, so mine until the freeze, and the deposit before it, are final.
    const frozenAt = await l1Client.getBlockNumber();
    const finalized = (await l1Client.getBlock({ blockTag: 'finalized' })).number;
    await rollupSetup.context.cheatCodes.eth.mine(Number(frozenAt - finalized));

    const depositCandidate = async (
      recipient: AztecAddress,
      sharedSecretSalt: Fr,
      { event }: DepositResult,
    ): Promise<DepositRefundCandidate> => {
      const { secret, instance } = findPasskeyTestAccount(rollupSetup.fundedAccounts, recipient);
      return {
        messageKey: event!.messageKey,
        messageLeafIndex: event!.leafIndex,
        sharedSecretSalt,
        amount: event!.amount,
        recipient: await CompleteAddress.fromSecretKeyAndInstance(secret, instance),
        recipientMasterNullifierHidingKey: (await passkeyRefundRecipient(rollupSetup.fundedAccounts, recipient))
          .l2RecipientMasterNullifierHidingKey,
      };
    };
    deposits.set('note deposit', await depositCandidate(alice, noteDepositSecret, noteDeposit));
    deposits.set('frozen deposit', await depositCandidate(carol, frozenDepositSecret, frozenDeposit));
    deposits.set('unprocessed deposit', await depositCandidate(dave, unprocessedDepositSecret, unprocessedDeposit));
    freezeArchive = await resolveFreezeArchive(portal.portal, aztecNode);
    for (const [name, deposit] of deposits) {
      eligibilityAfterFreeze.set(name, await classifyDepositRefund(portal.portal, aztecNode, deposit, freezeArchive));
    }

    const l1Context = {
      portal: portal.portal,
      chain: aztecNode,
      signer: portal.signer,
      l2Token: portal.contract.address,
    };
    const frozenNotesRecipient = EthAddress.random();
    const frozenDepositRecipient = EthAddress.random();
    const unprocessedDepositRecipient = EthAddress.random();
    const notesToRefund = await getRefundableFrozenNotes(
      portal.portal,
      portal.contract,
      aztecNode,
      bob,
      portal.resolveSpendMetadata,
    );
    expect(notesToRefund).toHaveLength(1);

    const carolRefundRecipient = await passkeyRefundRecipient(rollupSetup.fundedAccounts, carol);
    const daveRefundRecipient = await passkeyRefundRecipient(rollupSetup.fundedAccounts, dave);
    // The portal's executor pays the recipient everything: a refund carries no tip.
    const executorCallFor = (recipient: EthAddress) =>
      payoutExecutorCall(portal, recipient, { tipRecipient: recipient });
    const bobOwner = findPasskeyTestAccount(rollupSetup.fundedAccounts, bob).account;
    const frozenNotesCall = executorCallFor(frozenNotesRecipient);
    const frozenDepositCall = executorCallFor(frozenDepositRecipient);
    const unprocessedDepositCall = executorCallFor(unprocessedDepositRecipient);
    const requests: Array<{ kind: RefundKind; recipient: EthAddress; calldata: Hex }> = [
      {
        kind: 'frozen notes',
        recipient: frozenNotesRecipient,
        calldata: await buildRefundFrozenNotesCalldata(l1Context, {
          executorCall: frozenNotesCall,
          notesToRefund,
          owner: bobOwner,
          resolveSpendMetadata: portal.resolveSpendMetadata,
          migrationSignature: await signMigrationOf(bobOwner, frozenNotesCall),
        }),
      },
      {
        kind: 'frozen deposit',
        recipient: frozenDepositRecipient,
        calldata: await buildRefundFrozenDepositsCalldata(l1Context, {
          executorCall: frozenDepositCall,
          ...carolRefundRecipient,
          deposits: [
            {
              amount: REFUND_AMOUNT,
              sharedSecretSalt: frozenDepositSecret,
              messageKey: frozenDeposit.event!.messageKey,
              messageLeafIndex: frozenDeposit.event!.leafIndex,
            },
          ],
          migrationSignature: await signMigrationOf(carolRefundRecipient.l2Recipient, frozenDepositCall),
        }),
      },
      {
        kind: 'unprocessed deposit',
        recipient: unprocessedDepositRecipient,
        calldata: await buildRefundUnprocessedDepositCalldata(l1Context, {
          executorCall: unprocessedDepositCall,
          amount: REFUND_AMOUNT,
          sharedSecretSalt: unprocessedDepositSecret,
          ...daveRefundRecipient,
          messageLeafIndex: unprocessedDeposit.event!.leafIndex,
          migrationSignature: await signMigrationOf(daveRefundRecipient.l2Recipient, unprocessedDepositCall),
        }),
      },
    ];
    logger.info('Three refund proofs complete');

    relay = await RelayHarness.start(rollupSetup);
    // Each refund is one request for the frozen portal's refund call, at the gas limit that the wallet gives it.
    for (const { kind, recipient, calldata } of requests) {
      const { requestId } = await relay.request(
        alice,
        { to: portal.portal.address.toString() as Address, data: calldata },
        { gasLimit: migrationRefundGasLimit(WALLET_KIND[kind], 1) },
      );
      refunds.set(kind, { kind, requestId, recipient, calldata });
      logger.info(`${kind} refund requested`);
    }
  }, TIMEOUT);

  afterAll(async () => {
    try {
      await relay?.stop();
    } finally {
      await rollupSetup?.teardown();
    }
  });

  it('classifies each deposit at the freeze archive, with the nullifier that its refund records', () => {
    expect(Object.fromEntries([...eligibilityAfterFreeze].map(([name, { kind }]) => [name, kind]))).toEqual({
      'note deposit': 'consumed',
      'frozen deposit': 'frozen-deposit',
      'unprocessed deposit': 'unprocessed-deposit',
    });
    for (const kind of ['frozen deposit', 'unprocessed deposit'] as const) {
      const refund = decodeFunctionData({ abi: OxidePortalAbi, data: refunds.get(kind)!.calldata });
      if (refund.functionName !== 'refundFrozenDeposits' && refund.functionName !== 'refundUnprocessedDeposit') {
        throw new Error(`${refund.functionName} is not a deposit refund`);
      }
      const nullifier =
        refund.functionName === 'refundFrozenDeposits' ? refund.args[0].nullifiers[0] : refund.args[0].siloedNullifier;
      expect(nullifier).toBe(eligibilityAfterFreeze.get(kind)!.nullifier.toString());
    }
  });

  it.each<RefundKind>(['frozen notes', 'frozen deposit', 'unprocessed deposit'])(
    'relays the %s refund',
    async kind => {
      const refund = refunds.get(kind)!;
      const { relayer } = await relay!.waitForExecution(refund.requestId);
      expect(relayer).toBe(relay!.relayerAddress);
      expect(await portal.getPublicTokenBalance(refund.recipient)).toBe(REFUND_AMOUNT);
    },
    TIMEOUT,
  );

  it('classifies a deposit as refunded only after its refund executes', async () => {
    const kinds: Partial<Record<DepositName, DepositRefundKind>> = {};
    for (const [name, deposit] of deposits) {
      kinds[name] = (
        await classifyDepositRefund(portal.portal, rollupSetup.context.aztecNode, deposit, freezeArchive)
      ).kind;
    }
    expect(kinds).toEqual({
      'note deposit': 'consumed',
      'frozen deposit': 'refunded',
      'unprocessed deposit': 'refunded',
    });
  });

  // The nullifier plus the BN254 modulus is a different bytes32, but the same field element. The circuit cannot tell
  // the two apart, and the portal keys a spent refund nullifier by its raw bytes32, so the alias gets past the spent
  // set. The verifier contract refuses a public input at or above the modulus, so the portal accepts only the canonical
  // nullifier. The unprocessed flow runs the verifier before the enclave signature, so the verifier refuses it first.
  it(
    'refuses an executed unprocessed deposit refund replayed under its nullifier plus the field modulus',
    async () => {
      const refund = decodeFunctionData({ abi: OxidePortalAbi, data: refunds.get('unprocessed deposit')!.calldata });
      if (refund.functionName !== 'refundUnprocessedDeposit') {
        throw new Error(`${refund.functionName} is not an unprocessed deposit refund`);
      }
      const [args] = refund.args;
      await expect(
        rollupSetup.context.deployL1ContractsValues.l1Client.simulateContract({
          address: portal.portal.address.toString() as Address,
          abi: OxidePortalAbi,
          functionName: 'refundUnprocessedDeposit',
          args: [{ ...args, siloedNullifier: aliasedByTheModulus(args.siloedNullifier) }],
        }),
      ).rejects.toThrow(VALUE_GE_FIELD_ORDER);
    },
    TIMEOUT,
  );

  it('empties the portal with the three refunds, and pays the relayer no token', async () => {
    for (const refund of refunds.values()) {
      expect(await relay!.executed(refund.requestId)).toBe(true);
    }
    expect(await portal.token.read.balanceOf([relay!.relayerAddress])).toBe(0n);
    expect(await portal.getPortalBalance()).toBe(0n);
  });
});
