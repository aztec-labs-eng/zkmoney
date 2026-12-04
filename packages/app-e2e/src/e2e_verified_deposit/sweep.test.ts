import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';

import { TX_AMOUNT_CAP } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';
import { OxidePortalContract } from '@oxide/l1-contracts';
import { VerifiedOxidePortalAbi } from '@oxide/l1-contracts/abis/VerifiedOxidePortal.js';

import type { SentAuthorization, VerifiedSipa } from '@obsidion/app-client/verified_sipa.js';
import { VerifiedDepositSIPAFactoryAbi } from '@obsidion/l1-contracts/artifacts.js';
import type { BroadcastL1Operation } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { type Address, type Hex, bytesToHex, decodeFunctionData } from 'viem';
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
// epoch is proven. The second proves the epoch, and the later cases sweep with an Outbox witness.
describe('e2e_verified_deposit/sweep', () => {
  const logger = getLogger();
  let setup: VerifiedDepositSetup;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    setup = await setupVerifiedDeposit();
  }, TIMEOUT);

  afterAll(() => setup?.teardown());

  // Set by the second case: a funded SIPA whose checkpoint log witness operation reverts after the proof.
  let stale: {
    sipa: VerifiedSipa;
    sent: SentAuthorization;
    operationId: Hex;
    /** Wall-clock and L1 time when the authorization's root reached the Outbox. */
    proven: { at: number; l1Timestamp: bigint };
    authorizedAt: number;
  };
  // Set by the third case: the Outbox witness broadcast of the same authorization.
  let outbox: { operation: BroadcastL1Operation; operationId: Hex };
  // Set by the fourth case: an operation that the relayer simulates again, and that reverts, on each check.
  let foreignOperationId: Hex;

  const token = () => setup.plain.token;
  const provenCheckpoint = () => setup.verified.checkpointLog.getProvenCheckpointNumber();

  /** Simulates the `deployAndSweep` call of `operation`, which must revert with `error`. */
  const expectSweepReverts = async (operation: BroadcastL1Operation, error: RegExp) => {
    const call = decodeFunctionData({ abi: VerifiedDepositSIPAFactoryAbi, data: bytesToHex(operation.calldata) });
    if (call.functionName !== 'deployAndSweep') {
      throw new Error(`the sweep broadcast calls ${call.functionName}`);
    }
    await expect(
      setup.l1Client.simulateContract({
        address: setup.verifiedSIPAFactory,
        abi: FACTORY_ABI,
        functionName: 'deployAndSweep',
        args: call.args,
      }),
    ).rejects.toThrow(error);
  };

  /** What the verified portal credited to the recipient of `sipa`, over every sweep of it. */
  const creditedTo = async (sipa: VerifiedSipa) => {
    const receipts = await findSweepReceipts(setup.l1Client, token().address, sipa.sipa);
    return receipts
      .flatMap(receipt => OxidePortalContract.parseDepositEvents(receipt, setup.verified.portal.portal.address))
      .filter(part => part.recipientCommitment.equals(sipa.recipientCommitment))
      .reduce((sum, part) => sum + part.amount, 0n);
  };

  const balanceOf = (address: Address) => token().read.balanceOf([address]);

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
    const { l1Client, relayer, rollupSetup } = setup;
    const sipa = await setup.prepareSipa();
    const sent = await setup.authorize(sipa);
    const authorizedAt = Date.now();
    const { operation, witness } = await setup.sweepOperation(sipa, sent);
    expect(witness.fromOutbox).toBe(false);
    const operationId = await setup.broadcast(operation);
    await relayer.waitForOperation(operationId, row => row.status === 'waiting');

    await rollupSetup.waitForReceiptProven(await rollupSetup.context.aztecNode.getTxReceipt(sent.txHash));
    const proven = { at: Date.now(), l1Timestamp: (await l1Client.getBlock()).timestamp };
    expect(await provenCheckpoint()).toBeGreaterThanOrEqual(witness.checkpointNumber);
    await setup.fund(sipa.sipa, TX_AMOUNT_CAP);

    await expectSweepReverts(operation, /MessageRoot__UseOutbox/);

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
    expect(await balanceOf(sipa.sipa)).toBe(TX_AMOUNT_CAP);
    expect(await findSweepReceipts(l1Client, token().address, sipa.sipa)).toEqual([]);
    stale = { sipa, sent, operationId, proven, authorizedAt };
  });

  it('the same authorization, broadcast with an Outbox witness, sweeps the SIPA, and the stale operation is dropped', async () => {
    const { relayer, rollupSetup } = setup;
    const { operation, witness } = await setup.sweepOperation(stale.sipa, stale.sent);
    expect(witness.fromOutbox).toBe(true);
    const operationId = await setup.broadcast(operation);

    await relayer.waitForOperation(operationId, row => row.status === 'executed');
    expect(await balanceOf(stale.sipa.sipa)).toBe(0n);
    expect(await creditedTo(stale.sipa)).toBe(TX_AMOUNT_CAP - setup.sweepTip);
    // The checkpoint log witness operation reverts on an empty SIPA, and its balance condition no longer holds.
    await relayer.waitForOperation(stale.operationId, row => row.status === 'dropped');
    outbox = { operation, operationId };

    const { aztecNode } = rollupSetup.context;
    const { blockNumber } = await aztecNode.getTxReceipt(stale.sent.txHash);
    const authorizationBlock = await aztecNode.getBlock(blockNumber!);
    logger.info(
      `[verified-deposit] from the authorization's transaction to its root in the Outbox: ` +
        `${stale.proven.l1Timestamp - authorizationBlock!.header.globalVariables.timestamp} s of L1 time, ` +
        `${((stale.proven.at - stale.authorizedAt) / 1000).toFixed(1)} s of wall-clock time`,
    );
  });

  it("an operation aimed at another account's SIPA, built from this account's authorization, moves no funds", async () => {
    const { l1Client, relayer, rollupSetup } = setup;
    const foreign = await setup.prepareSipa(rollupSetup.context.accounts[1]);
    await setup.fund(foreign.sipa, TX_AMOUNT_CAP);
    const { operation } = await setup.sweepOperation(foreign, stale.sent);
    foreignOperationId = await setup.broadcast(operation);

    await expectSweepReverts(operation, /MerkleLib__InvalidRoot/);
    await relayer.waitForOperation(
      foreignOperationId,
      ({ status, lastReason, attempts }) =>
        status === 'pending' && lastReason === 'simulation_reverted' && attempts >= 2,
    );
    expect(await balanceOf(foreign.sipa)).toBe(TX_AMOUNT_CAP);
    expect(await findSweepReceipts(l1Client, token().address, foreign.sipa)).toEqual([]);
  });

  it('a later funding waits for a new broadcast, and the same operation broadcast again, before or after the funding, sweeps it', async () => {
    const { relayer } = setup;
    const swept = (await relayer.store.getPendingL1Operation(outbox.operationId))!;
    expect(swept.status).toBe('executed');
    await setup.fund(stale.sipa.sipa, TX_AMOUNT_CAP);

    // The relayer simulates the other account's operation once on each check, so two more attempts are two checks
    // after the funding.
    const { attempts } = (await relayer.store.getPendingL1Operation(foreignOperationId))!;
    await relayer.waitForOperation(foreignOperationId, row => row.attempts >= attempts + 2);
    expect((await relayer.store.getPendingL1Operation(outbox.operationId))!.status).toBe('executed');
    expect(await balanceOf(stale.sipa.sipa)).toBe(TX_AMOUNT_CAP);

    // A broadcast from a later L2 block reopens the executed operation.
    expect(await setup.broadcast(outbox.operation)).toBe(outbox.operationId);
    const reswept = await relayer.waitForOperation(
      outbox.operationId,
      row => row.status === 'executed' && row.l2BlockNumber > swept.l2BlockNumber,
    );
    expect(await balanceOf(stale.sipa.sipa)).toBe(0n);
    expect(await creditedTo(stale.sipa)).toBe(2n * (TX_AMOUNT_CAP - setup.sweepTip));

    // Broadcast on an empty SIPA, the operation waits for the next funding.
    await setup.broadcast(outbox.operation);
    await relayer.waitForOperation(
      outbox.operationId,
      row => row.status === 'waiting' && row.l2BlockNumber > reswept.l2BlockNumber,
    );
    await setup.fund(stale.sipa.sipa, TX_AMOUNT_CAP);
    await relayer.waitForOperation(outbox.operationId, row => row.status === 'executed');
    expect(await balanceOf(stale.sipa.sipa)).toBe(0n);
    expect(await creditedTo(stale.sipa)).toBe(3n * (TX_AMOUNT_CAP - setup.sweepTip));
  });
});
