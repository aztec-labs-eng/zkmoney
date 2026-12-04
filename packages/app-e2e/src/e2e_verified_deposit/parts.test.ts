import { Fr } from '@aztec-labs/aztec.js/fields';
import { TxHash } from '@aztec-labs/aztec.js/tx';

import { TX_AMOUNT_CAP } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';
import { passkeySpendMetadata } from '@oxide/end-to-end/dest/src/test_utils/rollup/passkey_accounts.js';
import { OxidePortalContract } from '@oxide/l1-contracts';

import {
  type PortalDeposit,
  isAlreadyClaimedDepositError,
  readPortalDeposits,
  readSipaDepositsConsumed,
} from '@obsidion/sdk';
import { type Address, type Hex, bytesToHex } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { findSweepReceipts } from '../test_utils/deposit/deposit_l1.js';
import { type VerifiedDepositSetup, setupVerifiedDeposit } from './setup.js';

const TIMEOUT = 1_200_000;

/** Each funding is above the portal's cap for one transaction, so the verified portal credits it in two parts. */
const FUNDING = 2n * TX_AMOUNT_CAP;

// The cases share one chain and one SIPA, and run in declaration order.
describe('e2e_verified_deposit/parts', () => {
  let setup: VerifiedDepositSetup;
  let sipa: Awaited<ReturnType<VerifiedDepositSetup['prepareSipa']>>;
  let sent: Awaited<ReturnType<VerifiedDepositSetup['authorize']>>;
  let fromBlock: bigint;
  // The parts each read returned.
  let first: PortalDeposit[];
  let second: PortalDeposit[];
  let firstSweepBlock: bigint;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    setup = await setupVerifiedDeposit();
    fromBlock = await setup.l1PublicClient.getBlockNumber({ cacheTime: 0 });
    sipa = await setup.prepareSipa();
    sent = await setup.authorize(sipa);
  }, TIMEOUT);

  afterAll(() => setup?.teardown());

  const portal = () => setup.verified.portal;

  /** Every part on the verified portal to the SIPA's commitment, read the way the wallet reads them. */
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
    const [receipt] = await findSweepReceipts(setup.l1Client, setup.plain.token.address, sipa.sipa);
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

  it('each part is spent on L2 in a transfer of the verified token that settles', async () => {
    const { rollupSetup, user } = setup;
    const [, recipient] = rollupSetup.context.accounts;
    const scope = {
      l2Token: portal().contract.address,
      masterNullifierHidingKey: (await passkeySpendMetadata(rollupSetup.fundedAccounts, user, TxHash.zero()))
        .masterNullifierHidingKey,
    };
    const keys = second.map(part => part.key as Hex);
    const consumed = () => readSipaDepositsConsumed(rollupSetup.context.aztecNode, scope, keys);
    expect(await consumed()).toEqual(keys.map(() => false));

    for (const part of second) {
      portal().transferOps(user, recipient, part.amount);
    }
    const { tokenOperation } = await portal().submit(user);

    expect(tokenOperation.deposits).toHaveLength(second.length);
    expect(await consumed()).toEqual(keys.map(() => true));
    expect(await portal().getPrivateBalance(user)).toBe(0n);
    expect(await portal().getPrivateBalance(recipient)).toBe(2n * (FUNDING - setup.sweepTip));
  });
});
