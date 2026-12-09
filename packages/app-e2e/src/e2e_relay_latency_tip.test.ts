import { RollupAbi } from '@aztec-foundation/l1-artifacts';
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { BatchCall } from '@aztec-labs/aztec.js/contracts';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { Buffer32 } from '@aztec-labs/foundation/buffer';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';

import { RelayWithdrawalAdapterAbi } from '@obsidion/l1-contracts/artifacts.js';
import { type Address, type PublicClient, getAbiItem, hexToNumber, isAddressEqual, toFunctionSelector } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { RELAY_GAS_LIMITS } from '../../sdk/src/services/relay/relayQuote.js';
import { holdL1BaseFee } from './test_utils/l1/gas.js';
import { getL1PrivateKey } from './test_utils/l1/l1.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { buildRelayExit } from './test_utils/relay/relay_exit.js';
import { RelayStack } from './test_utils/relay/relay_stack.js';
import { RollupSetup } from './test_utils/rollup/rollup_setup.js';

const TIMEOUT = 1_500_000;
const TOKEN = 10n ** 18n;
const AZTEC = 10n ** 18n;

const L2_DEPOSIT = 100n * TOKEN;
const EXIT_AMOUNT = 40n * TOKEN;

/** The L1 base fee that the request is quoted and run at. See `e2e_relay_sponsored`. */
const L1_BASE_FEE_WEI = 20n * 10n ** 9n;
/**
 * What the exit offers the first prover of its checkpoint. At the suite's base fee a unit of L1 gas costs 0.002 AZTEC,
 * and the relayer prices a partial proof and the tip's claim at about 1.8M gas, 3,800 AZTEC with its priority fee.
 */
const LATENCY_TIP = 6_000n * AZTEC;
const SPONSOR_FUNDING = 20_000n * AZTEC;
const ALLOWANCE = 20_000n * AZTEC;
const TIP_CAPS = { maxRelayTip: 2_000n * AZTEC, maxLatencyTip: 10_000n * AZTEC };

/**
 * A relayed exit that pays for its own proof. The chain runs the production sequencer, and nothing proves an epoch
 * unless the relayer asks its prover node to. The exit's request carries a latency tip, so the relayer proves the
 * part of the epoch that holds the burn and the request, through aztec-relay's `ProofTimestamper`, finalizes the exit
 * and claims the relay payout and the tip.
 */
describe('e2e_relay_latency_tip', () => {
  const logger = getLogger();
  const relayerPrivateKey = getL1PrivateKey(9);

  let rollupSetup: RollupSetup;
  let l1Client: ExtendedViemWalletClient;
  let portal: Portal;
  let relay: RelayStack;
  let alice: AztecAddress;
  let releaseBaseFee: (() => Promise<void>) | undefined;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await RollupSetup.create({ accounts: { amount: 1 }, mode: 'pipelined' });
    [alice] = rollupSetup.context.accounts;
    l1Client = rollupSetup.context.deployL1ContractsValues.l1Client;
    portal = await new PortalFactory(rollupSetup).deployPortal({ mintAmount: L2_DEPOSIT });
    await portal.depositAndStore(alice, L2_DEPOSIT);

    relay = await RelayStack.deploy(rollupSetup, {
      admin: alice,
      relayerPrivateKey,
      allowance: ALLOWANCE,
      tipCaps: TIP_CAPS,
    });
    await relay.sponsorFunctions([
      {
        target: relay.withdrawalAdapter,
        selector: hexToNumber(toFunctionSelector(getAbiItem({ abi: RelayWithdrawalAdapterAbi, name: 'withdraw4' }))),
        maxGasLimit: RELAY_GAS_LIMITS.withdrawal,
      },
    ]);
    await relay.fundSponsor(SPONSOR_FUNDING);
    await relay.passSponsorChangeDelay();

    const proverNode = await relay.startProverNode();
    releaseBaseFee = await holdL1BaseFee(rollupSetup, L1_BASE_FEE_WEI);
    relay.startRelayer({ prover: { node: proverNode, provingCostPerCheckpoint: 0n, provingSeconds: 60n } });
  }, TIMEOUT);

  afterAll(async () => {
    await releaseBaseFee?.();
    await relay?.stop();
    await rollupSetup?.teardown();
  });

  it('proves the epoch prefix of a tipped exit through the timestamper, finalizes the exit and claims the tip', async () => {
    const start = Date.now();
    const mark = (stage: string, detail: Record<string, unknown> = {}) =>
      logger.info(`[relay-e2e] tipped exit: ${stage} at +${((Date.now() - start) / 1000).toFixed(1)}s`, detail);
    const { aztecNode, wallet } = rollupSetup.context;
    const rollup = rollupSetup.context.deployL1ContractsValues.l1ContractAddresses.rollupAddress.toString() as Address;
    const recipient = EthAddress.random();
    const relayerAztec = await relay.aztecBalance(relay.relayerAddress);
    const provenBefore = await rollupSetup.rollup.getProvenCheckpointNumber();

    // Tx 1: the burn. The TEE signs once the burn's checkpoint is on L1, long before anything proves it.
    const burn = await portal.withdraw(alice, recipient, EXIT_AMOUNT, 0n);
    mark('burn mined', { txHash: burn.receipt.txHash.toString(), block: burn.receipt.blockNumber });
    await retryUntil(
      async () => (await aztecNode.getBlockNumber('checkpointed')) >= burn.receipt.blockNumber!,
      'the checkpoint of the burn on L1',
      180,
      1,
    );
    // Tx 2: the relay request, with a latency tip that is due within an hour.
    const exit = await buildRelayExit(
      portal,
      aztecNode,
      relay.publicClient as PublicClient,
      relay.withdrawalAdapter,
      relay.relayFor(alice),
      burn.withdrawals[0],
      { tip: LATENCY_TIP, ttlSeconds: 3600n },
    );
    const { id, quote } = exit.request;
    expect(quote.latencyTip).toBe(LATENCY_TIP);
    expect(await rollupSetup.rollup.getProvenCheckpointNumber()).toBeLessThan(exit.anchorCheckpoint);
    mark('TEE signed at the unproven checkpoint', { anchorCheckpoint: exit.anchorCheckpoint, provenBefore });
    const { receipt: requestReceipt } = await new BatchCall(wallet, exit.interactions).send({ from: alice });
    mark('L2 request mined', {
      id,
      quote,
      txHash: requestReceipt.txHash.toString(),
      block: requestReceipt.blockNumber,
    });

    await retryUntil(
      async () => (await portal.getPublicTokenBalance(recipient)) === EXIT_AMOUNT,
      'the relayer proving the epoch prefix and finalizing the exit',
      900,
      2,
    );
    const executed = await relay.callExecuted(id);
    mark('L1 execution mined', { txHash: executed.transactionHash, callGasUsed: executed.args.gasUsed });
    expect(await portal.portal.isWithdrawalSpent(Buffer32.fromString(exit.withdrawalId))).toBe(true);

    // The proof that moved the proven tip past the request is the relayer's, and it went through the timestamper.
    const proofs = await l1Client.getContractEvents({
      address: rollup,
      abi: RollupAbi,
      eventName: 'L2ProofVerified',
      args: { proverId: relay.relayerAddress },
      fromBlock: 0n,
    });
    expect(proofs.length).toBeGreaterThan(0);
    const proof = proofs.at(-1)!;
    const proofTx = await l1Client.getTransaction({ hash: proof.transactionHash });
    const proofReceipt = await l1Client.getTransactionReceipt({ hash: proof.transactionHash });
    expect(isAddressEqual(proofTx.to!, relay.timestamper)).toBe(true);
    // The prover node proves no full epoch on its own, so the proof is the one the relayer started for the tip.
    const provenCheckpoint = await rollupSetup.rollup.getProvenCheckpointNumber();
    const provenEpoch = await rollupSetup.rollup.getEpochNumberForCheckpoint(provenCheckpoint);
    const currentEpoch = await rollupSetup.rollup.getCurrentEpochNumber();
    mark('partial proof on L1', {
      txHash: proof.transactionHash,
      provenCheckpoint: proof.args.checkpointNumber,
      gasUsed: proofReceipt.gasUsed,
      provenEpoch,
      currentEpoch,
    });

    const tip = await retryUntil(() => relay.latencyTipClaimed(id), 'the relayer claiming the latency tip', 300, 2);
    expect(tip.args.amount).toBe(LATENCY_TIP);
    const claimed = await retryUntil(() => relay.claimed(id), 'the relayer claiming its payout', 300, 2);
    mark('payouts claimed', {
      claimTxHash: claimed.transactionHash,
      payment: claimed.args.payment,
      tipTxHash: tip.transactionHash,
      latencyTip: tip.args.amount,
    });
    expect(await relay.aztecBalance(relay.relayerAddress)).toBe(relayerAztec + claimed.args.payment! + LATENCY_TIP);
  });
});
