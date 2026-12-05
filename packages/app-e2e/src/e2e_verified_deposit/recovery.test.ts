import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { TX_AMOUNT_CAP } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';

import type { Address } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { findSweepReceipts } from '../test_utils/deposit/deposit_l1.js';
import { expectContractCode, expectNoContractCode } from '../test_utils/l1/l1.js';
import { type VerifiedDepositSetup, setupVerifiedDeposit } from './setup.js';

const TIMEOUT = 1_200_000;

describe('e2e_verified_deposit/recovery', () => {
  let setup: VerifiedDepositSetup;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    setup = await setupVerifiedDeposit();
  }, TIMEOUT);

  afterAll(() => setup?.teardown());

  const balanceOf = (address: Address) => setup.portal.token.read.balanceOf([address]);
  const newTarget = () => EthAddress.random().toString() as Address;

  it('the recovery account deploys a clone that has no code and takes its funds back', async () => {
    const sipa = await setup.prepareSipa();
    await setup.fund(sipa.sipa, TX_AMOUNT_CAP);
    await expectNoContractCode(setup.l1Client, sipa.sipa);

    const target = newTarget();
    await setup.recover(sipa, target);

    expect(await balanceOf(target)).toBe(TX_AMOUNT_CAP);
    expect(await balanceOf(sipa.sipa)).toBe(0n);
    await expectContractCode(setup.l1Client, sipa.sipa);
  });

  it('a funding above the limit of the tier is not swept by the relayer and comes back', async () => {
    const { relayer } = setup;
    const sipa = await setup.prepareSipa();
    const sent = await setup.authorize(sipa);
    const { operation } = await setup.sweepOperation(sipa, sent);
    const operationId = await setup.broadcast(operation);
    await setup.fund(sipa.sipa, TX_AMOUNT_CAP);
    const swept = await relayer.waitForOperation(operationId, row => row.status === 'executed');
    const [sweep] = await findSweepReceipts(setup.l1Client, setup.portal.token.address, sipa.sipa);

    const funding = sent.authorization.maxAmount + TX_AMOUNT_CAP;
    await setup.broadcast(operation);
    await setup.fund(sipa.sipa, funding);
    await expect(setup.simulateSweep(operation)).rejects.toThrow(/OxidePortal__AmountAboveAuthorizedCap/);
    await relayer.waitForOperation(
      operationId,
      ({ status, lastReason, attempts, l2BlockNumber }) =>
        l2BlockNumber > swept.l2BlockNumber &&
        status === 'pending' &&
        lastReason === 'simulation_reverted' &&
        attempts >= 2,
    );
    expect(await balanceOf(sipa.sipa)).toBe(funding);
    expect(await findSweepReceipts(setup.l1Client, setup.portal.token.address, sipa.sipa)).toEqual([sweep]);

    const target = newTarget();
    await setup.recover(sipa, target);
    expect(await balanceOf(target)).toBe(funding);
    expect(await balanceOf(sipa.sipa)).toBe(0n);
    await relayer.waitForOperation(operationId, row => row.status === 'dropped');
  });
});
