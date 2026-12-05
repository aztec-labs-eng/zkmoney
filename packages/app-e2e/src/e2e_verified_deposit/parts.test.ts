import { Fr } from '@aztec-labs/aztec.js/fields';
import { TxHash } from '@aztec-labs/aztec.js/tx';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { TX_AMOUNT_CAP } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';
import { passkeySpendMetadata } from '@oxide/end-to-end/dest/src/test_utils/rollup/passkey_accounts.js';
import { type DepositEvent, OxidePortalContract } from '@oxide/l1-contracts';

import { broadcastL1Operation } from '@obsidion/app-client/broadcaster.js';
import { DEPOSIT_SWEEP_FEE } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { computeL1OperationId } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { readSIPAImplementation } from '@obsidion/l1-contracts/sipa_factory.js';
import { deriveRecoveryCommitment } from '@obsidion/resolver-lib/resolution.js';
import {
  type PortalDeposit,
  isAlreadyClaimedDepositError,
  readPortalDeposits,
  readSipaDepositsConsumed,
} from '@obsidion/sdk';
import { type Address, type Hex, bytesToHex } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildDepositSweepOperation, findSweepReceipts, prepareSipa } from '../test_utils/deposit/deposit_l1.js';
import { type VerifiedDepositSetup, setupVerifiedDeposit } from './setup.js';

const TIMEOUT = 1_200_000;

/** Each funding is above the portal's cap for one transaction, so the portal credits it in two parts. */
const FUNDING = 2n * TX_AMOUNT_CAP;

/**
 * The funding of a deposit SIPA on the same row. The portal credits it in one part, small enough to move with a
 * verified part under the cap of one transfer.
 */
const DEPOSIT_FUNDING = 2n * DEPOSIT_SWEEP_FEE;

// The cases share one chain and one verified SIPA, and run in declaration order.
describe('e2e_verified_deposit/parts', () => {
  let setup: VerifiedDepositSetup;
  let sipa: Awaited<ReturnType<VerifiedDepositSetup['prepareSipa']>>;
  let sent: Awaited<ReturnType<VerifiedDepositSetup['authorize']>>;
  let fromBlock: bigint;
  // The parts each read returned.
  let first: PortalDeposit[];
  let second: PortalDeposit[];
  let firstSweepBlock: bigint;
  // The one part of the deposit SIPA's sweep.
  let depositPart: DepositEvent;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    setup = await setupVerifiedDeposit();
    fromBlock = await setup.l1PublicClient.getBlockNumber({ cacheTime: 0 });
    sipa = await setup.prepareSipa();
    sent = await setup.authorize(sipa);
  }, TIMEOUT);

  afterAll(() => setup?.teardown());

  const portal = () => setup.portal;

  /** Every part on the portal to the SIPA's commitment, read the way the wallet reads them. */
  const readParts = async () =>
    readPortalDeposits(
      setup.l1PublicClient,
      [portal().portal.address.toString() as Address],
      [bytesToHex(sipa.recipientCommitment.toBuffer())],
      fromBlock,
      await setup.l1PublicClient.getBlockNumber({ cacheTime: 0 }),
    );

  const store = (part: PortalDeposit) => portal().storeDeposit(setup.user, part.amount, sipa.salt, part.index);

  /** Builds the witness that holds now, broadcasts the sweep, funds the SIPA and waits for the sweep. */
  const fundAndSweep = async (after = 0n) => {
    const { operation } = await setup.sweepOperation(sipa, sent);
    const operationId = await setup.broadcast(operation);
    await setup.fund(sipa.sipa, FUNDING);
    return setup.relayer.waitForOperation(operationId, row => row.status === 'executed' && row.l2BlockNumber > after);
  };

  it('the wallet reads every part of a split verified deposit, and stores and claims each', async () => {
    firstSweepBlock = (await fundAndSweep()).l2BlockNumber;
    first = await readParts();

    const credited = FUNDING - setup.sweepTip;
    expect(first.map(part => part.amount)).toEqual([TX_AMOUNT_CAP, credited - TX_AMOUNT_CAP]);
    const [receipt] = await findSweepReceipts(setup.l1Client, portal().token.address, sipa.sipa);
    const events = OxidePortalContract.parseDepositEvents(receipt, portal().portal.address);
    expect(first.map(({ key, index, amount }) => ({ key, index, amount }))).toEqual(
      events.map(event => ({ key: event.messageKey.toString(), index: event.leafIndex, amount: event.amount })),
    );

    await setup.rollupSetup.makeInboxMessageConsumable(...first.map(part => Fr.fromHexString(part.key)));
    for (const part of first) {
      await store(part);
    }
    expect(await portal().getPrivateBalance(setup.user)).toBe(credited);
  });

  it('a second read stores nothing twice and picks up the second funding', async () => {
    await fundAndSweep(firstSweepBlock);
    second = await readParts();

    expect(second.slice(0, first.length)).toEqual(first);
    const fresh = second.slice(first.length);
    expect(fresh.map(part => part.amount)).toEqual(first.map(part => part.amount));

    await setup.rollupSetup.makeInboxMessageConsumable(...fresh.map(part => Fr.fromHexString(part.key)));
    for (const part of first) {
      await expect(store(part)).rejects.toSatisfy(isAlreadyClaimedDepositError);
    }
    for (const part of fresh) {
      await store(part);
    }
    expect(await portal().getPrivateBalance(setup.user)).toBe(2n * (FUNDING - setup.sweepTip));
  });

  it('the relayer sweeps a deposit SIPA of the same row into the same portal, and its note is stored on the same token', async () => {
    const { l1Client, l1PublicClient, rollupSetup, relayer, user } = setup;
    const depositSIPAFactory = rollupSetup.depositSIPAFactory.toString() as Address;
    const l1 = {
      token: portal().token.address as Address,
      depositSIPAFactory,
      depositSIPAImplementation: await readSIPAImplementation(l1PublicClient, depositSIPAFactory),
      depositSubsidy: portal().depositSubsidyAddress.toString() as Address,
      operationExecutor: portal().operationExecutorAddress.toString() as Address,
    };
    const recoveryCommitment = deriveRecoveryCommitment(Fr.random(), EthAddress.fromString(l1Client.account.address));
    const prepared = await prepareSipa(l1PublicClient, l1, { recipient: user, recoveryCommitment });
    await setup.fund(prepared.sipa, DEPOSIT_FUNDING);
    const operation = buildDepositSweepOperation(l1, prepared, { recoveryCommitment });
    await broadcastL1Operation(setup.broadcaster, operation).send({ from: user });
    await relayer.waitForOperation(computeL1OperationId(operation), row => row.status === 'executed');

    const [receipt] = await findSweepReceipts(l1Client, l1.token, prepared.sipa);
    const parts = OxidePortalContract.parseDepositEvents(receipt, portal().portal.address);
    expect(parts.map(part => part.amount)).toEqual([DEPOSIT_FUNDING - DEPOSIT_SWEEP_FEE]);
    [depositPart] = parts;

    await rollupSetup.makeInboxMessageConsumable(depositPart.messageKey);
    await portal().storeDeposit(user, depositPart.amount, prepared.sharedSecretSalt, depositPart.leafIndex);
    expect(await portal().getPrivateBalance(user)).toBe(2n * (FUNDING - setup.sweepTip) + depositPart.amount);
  });

  it("each verified part and the deposit SIPA's note are spent on L2 in one transfer that settles", async () => {
    const { rollupSetup, user } = setup;
    const [, recipient] = rollupSetup.context.accounts;
    const scope = {
      l2Token: portal().contract.address,
      masterNullifierHidingKey: (await passkeySpendMetadata(rollupSetup.fundedAccounts, user, TxHash.zero()))
        .masterNullifierHidingKey,
    };
    const keys = [...second.map(part => part.key as Hex), depositPart.messageKey.toString() as Hex];
    const consumed = () => readSipaDepositsConsumed(rollupSetup.context.aztecNode, scope, keys);
    expect(await consumed()).toEqual(keys.map(() => false));

    // A transaction carries four transfers, so the deposit note moves with the last verified part.
    const amounts = second.map(part => part.amount);
    amounts[amounts.length - 1] += depositPart.amount;
    for (const amount of amounts) {
      portal().transferOps(user, recipient, amount);
    }
    const { tokenOperation } = await portal().submit(user);

    expect(tokenOperation.deposits).toHaveLength(keys.length);
    expect(await consumed()).toEqual(keys.map(() => true));
    expect(await portal().getPrivateBalance(user)).toBe(0n);
    expect(await portal().getPrivateBalance(recipient)).toBe(2n * (FUNDING - setup.sweepTip) + depositPart.amount);
  });
});
