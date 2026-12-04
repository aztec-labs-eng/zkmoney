import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';

import { TX_AMOUNT_CAP } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';
import { OxidePortalContract } from '@oxide/l1-contracts';
import { VerifiedOxidePortalAbi } from '@oxide/l1-contracts/abis/VerifiedOxidePortal.js';

import { VerifiedDepositSIPAFactoryAbi } from '@obsidion/l1-contracts/artifacts.js';
import { bytesToHex, decodeFunctionData } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { findSweepReceipts } from '../test_utils/deposit/deposit_l1.js';
import { findRelayerTransactionHashes, readRelayerTransaction } from '../test_utils/l1/relayer_transaction.js';
import { type VerifiedDepositSetup, setupVerifiedDeposit } from './setup.js';

const TIMEOUT = 1_200_000;

/** A deposit of two parts: above the portal's cap for one transaction, below the limit of the tier. */
const DEPOSIT_AMOUNT = 2n * TX_AMOUNT_CAP;

/** The factory's errors and the portal's, which pass through the SIPA, so a revert is named. */
const FACTORY_ABI = [...VerifiedDepositSIPAFactoryAbi, ...VerifiedOxidePortalAbi.filter(item => item.type === 'error')];

// The cases share one chain and run in declaration order. The first sweeps with a checkpoint log witness before the
// epoch is proven. The second proves the epoch.
describe('e2e_verified_deposit/sweep', () => {
  const logger = getLogger();
  let setup: VerifiedDepositSetup;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    setup = await setupVerifiedDeposit();
  }, TIMEOUT);

  afterAll(() => setup?.teardown());

  const token = () => setup.plain.token;
  const provenCheckpoint = () => setup.verified.checkpointLog.getProvenCheckpointNumber();

  it('the relayer sweeps a verified SIPA from its checkpoint log witness broadcast, before the epoch is proven', async () => {
    const { l1Client, plain, verified, relayer, relayerAddress, rollupSetup } = setup;
    const executor = plain.operationExecutorAddress;
    const sipa = await setup.prepareSipa();
    const fromBlock = await l1Client.getBlockNumber();

    const sent = await setup.authorize(sipa);
    const authorizedAt = Date.now();
    const { operation, witness } = await setup.sweepOperation(sipa, sent);
    expect(witness.fromOutbox).toBe(false);
    const operationId = await setup.broadcast(operation);
    await setup.fund(sipa.sipa, DEPOSIT_AMOUNT);

    // The worker of the plain portal, whose token pays out, sends the operation through its OperationExecutor.
    await relayer.waitForOperation(operationId, row => row.status === 'executed');
    const sweptAt = Date.now();
    const [hash] = await findRelayerTransactionHashes(l1Client, {
      token: token().address,
      executor,
      relayer: relayerAddress,
      fromBlock,
    });
    const relayerTx = await readRelayerTransaction(l1Client, hash, {
      token: token().address,
      executor,
      relayer: relayerAddress,
    });
    expect(relayerTx.receipt.to?.toLowerCase()).toBe(executor.toString().toLowerCase());
    expect(relayerTx.payout).toBe(setup.sweepTip);

    // The verified portal credits the rest to the account, in parts.
    const credited = DEPOSIT_AMOUNT - setup.sweepTip;
    const parts = OxidePortalContract.parseDepositEvents(relayerTx.receipt, verified.portal.portal.address);
    expect(parts.map(part => part.amount)).toEqual([TX_AMOUNT_CAP, credited - TX_AMOUNT_CAP]);
    expect(parts.every(part => part.recipientCommitment.equals(sipa.recipientCommitment))).toBe(true);
    expect(await verified.portal.getPortalBalance()).toBe(credited);
    expect(await token().read.balanceOf([sipa.sipa])).toBe(0n);
    expect(await token().read.balanceOf([executor.toString()])).toBe(0n);

    // No proof came between the authorization and the sweep.
    expect(await provenCheckpoint()).toBeLessThan(witness.checkpointNumber);

    const { aztecNode } = rollupSetup.context;
    const authorizationBlock = await aztecNode.getBlock((await aztecNode.getTxReceipt(sent.txHash)).blockNumber!);
    const sweepBlock = await l1Client.getBlock({ blockNumber: relayerTx.receipt.blockNumber });
    logger.info(
      `[verified-deposit] from the authorization's transaction to the sweep: ` +
        `${((sweptAt - authorizedAt) / 1000).toFixed(1)} s of wall-clock time after the authorization was mined, ` +
        `${sweepBlock.timestamp - authorizationBlock!.header.globalVariables.timestamp} s of L1 time`,
    );
  });

  it('a checkpoint log witness broadcast that is funded after the proof is deferred and never sent', async () => {
    const { l1Client, relayer, rollupSetup, verifiedSIPAFactory } = setup;
    const sipa = await setup.prepareSipa();
    const sent = await setup.authorize(sipa);
    const { operation, witness } = await setup.sweepOperation(sipa, sent);
    expect(witness.fromOutbox).toBe(false);
    const operationId = await setup.broadcast(operation);
    await relayer.waitForOperation(operationId, row => row.status === 'waiting');

    await rollupSetup.waitForReceiptProven(await rollupSetup.context.aztecNode.getTxReceipt(sent.txHash));
    expect(await provenCheckpoint()).toBeGreaterThanOrEqual(witness.checkpointNumber);
    await setup.fund(sipa.sipa, TX_AMOUNT_CAP);

    const call = decodeFunctionData({ abi: VerifiedDepositSIPAFactoryAbi, data: bytesToHex(operation.calldata) });
    if (call.functionName !== 'deployAndSweep') {
      throw new Error(`the sweep broadcast calls ${call.functionName}`);
    }
    await expect(
      l1Client.simulateContract({
        address: verifiedSIPAFactory,
        abi: FACTORY_ABI,
        functionName: 'deployAndSweep',
        args: call.args,
      }),
    ).rejects.toThrow(/MessageRoot__UseOutbox/);

    // The relayer simulates the operation again on each check, and each reverting simulation charges an attempt.
    const row = await relayer.waitForOperation(
      operationId,
      ({ status, lastReason, attempts }) =>
        status === 'pending' && lastReason === 'simulation_reverted' && attempts >= 2,
    );
    logger.info(
      `[verified-deposit] after the proof the relayer keeps the checkpoint log witness operation: status ` +
        `${row.status}, reason ${row.lastReason}, ${row.attempts} attempts`,
    );
    expect(await token().read.balanceOf([sipa.sipa])).toBe(TX_AMOUNT_CAP);
    expect(await findSweepReceipts(l1Client, token().address, sipa.sipa)).toEqual([]);
  });
});
