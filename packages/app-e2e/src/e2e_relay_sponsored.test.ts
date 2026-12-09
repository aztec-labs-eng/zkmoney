import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { BatchCall } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { BlockNumber } from '@aztec-labs/foundation/branded-types';
import { Buffer32 } from '@aztec-labs/foundation/buffer';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';
import { sleep } from '@aztec-labs/foundation/sleep';

import { gasPayment } from '@aztec-relay/relay-lib';
import { OxidePortalContract } from '@oxide/l1-contracts';
import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';

import { relayRequest, relayRequestMaxCost } from '@obsidion/app-client/relay_calls.js';
import { DepositSubsidyAbi, RelayWithdrawalAdapterAbi } from '@obsidion/l1-contracts/artifacts.js';
import { defaultForwardingTableFees } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';
import { readForwardingTableRow } from '@obsidion/l1-contracts/forwarding_table.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import { SipaIntent } from '@obsidion/l1-contracts/intent_sipa.js';
import { predictSIPA, readSIPAImplementation } from '@obsidion/l1-contracts/sipa_factory.js';
import { deriveRecoveryCommitment } from '@obsidion/resolver-lib/resolution.js';
import {
  type Address,
  BaseError,
  type Hex,
  type PublicClient,
  bytesToHex,
  hexToNumber,
  isAddressEqual,
  keccak256,
  toFunctionSelector,
} from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { RELAY_GAS_LIMITS } from '../../sdk/src/services/relay/relayQuote.js';
import { buildSipaSweepRelays } from '../../sdk/src/services/sipa/sipaIntents.js';
import { setDepositSubsidyConfig } from './test_utils/deposit/deposit_l1.js';
import { addTestForwardingTableRows } from './test_utils/deposit/forwarding_table.js';
import { holdL1BaseFee, setNextL1BaseFee } from './test_utils/l1/gas.js';
import { expectContractCode, expectNoContractCode, getL1PrivateKey, waitForL1 } from './test_utils/l1/l1.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { buildRelayExit, relayExitCalldata } from './test_utils/relay/relay_exit.js';
import { RelayStack } from './test_utils/relay/relay_stack.js';
import { RollupSetup } from './test_utils/rollup/rollup_setup.js';

const TIMEOUT = 900_000;
const TOKEN = 10n ** 18n;
const AZTEC = 10n ** 18n;

/** What Alice holds on L2 before she exits. */
const L2_DEPOSIT = 100n * TOKEN;
const EXIT_AMOUNT = 40n * TOKEN;
/** What the sender funds the SIPA with. */
const SIPA_DEPOSIT = 2n * TOKEN;
/** A funded deposit subsidy that pays its operation executor's sweeps, so a sweep that draws nothing chose not to. */
const SUBSIDY = { targetRelayerProfit: TOKEN / 4n, maxSubsidyPerOperation: 100n * TOKEN, minCreditedAmount: 0n };
const SUBSIDY_POT = 100n * TOKEN;

/**
 * The AZTEC the sponsor holds on the ledger, and what one subscriber can spend of it. At the suite's base fee a unit
 * of L1 gas costs 0.002 AZTEC, so a sweep's 550k gas limit with its price headroom takes 2,200 AZTEC of an allowance.
 */
const SPONSOR_FUNDING = 12_000n * AZTEC;
const ALLOWANCE = 10_000n * AZTEC;
const TIP_CAPS = { maxRelayTip: 2_000n * AZTEC, maxLatencyTip: 2_000n * AZTEC };
/**
 * The sponsor's limit for a sweep through this portal's deposit subsidy, which bounds the limit the SDK asks for. A
 * first sweep of the portal's token uses about 286k gas. The relayer counts a request's whole gas limit as its cost,
 * so a limit far above the use would hold the sweep back until the proof.
 */
const SWEEP_MAX_GAS_LIMIT = 330_000n;

/**
 * The L1 base fee that the relay requests are quoted and run at. Without a hold, the suite's near-empty blocks take
 * the base fee to a few wei, where anvil's 1 gwei tip is all that a transaction costs.
 */
const L1_BASE_FEE_WEI = 20n * 10n ** 9n;

const selectorOf = (abi: readonly unknown[], name: string) =>
  hexToNumber(
    toFunctionSelector(
      (abi as { type: string; name?: string }[]).find(item => item.type === 'function' && item.name === name) as never,
    ),
  );

/**
 * zk.money's L1 operations through aztec-relay instead of the Broadcaster and the Oxide relayer: the wallet requests
 * a relay through the `RelaySponsor`, the ledger's app, and aztec-relay's relayer runs the call through the
 * `RelayExecutor` and claims its payout from the `RelayVault`.
 *
 * The chain is automined: a checkpoint is on L1 as soon as its tx is mined, and it is proven only when the suite
 * asks, so a test sees the unproven and the proven state of each request.
 */
describe('e2e_relay_sponsored', () => {
  const logger = getLogger();
  const relayerPrivateKey = getL1PrivateKey(9);

  let rollupSetup: RollupSetup;
  let l1Client: ExtendedViemWalletClient;
  let portal: Portal;
  let relay: RelayStack;
  let alice: AztecAddress;
  let bob: AztecAddress;
  let depositSubsidy: Address;
  let token: Address;
  let releaseBaseFee: (() => Promise<void>) | undefined;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  /** Logs the seconds since the stage clock started, so a run records how long each stage of a relay took. */
  const stageClock = (flow: string) => {
    const start = Date.now();
    return (stage: string, detail: Record<string, unknown> = {}) =>
      logger.info(`[relay-e2e] ${flow}: ${stage} at +${((Date.now() - start) / 1000).toFixed(1)}s`, detail);
  };

  beforeAll(async () => {
    rollupSetup = await RollupSetup.create({ accounts: { amount: 2 } });
    [alice, bob] = rollupSetup.context.accounts;
    l1Client = rollupSetup.context.deployL1ContractsValues.l1Client;

    portal = await new PortalFactory(rollupSetup).deployPortal({
      mintAmount: L2_DEPOSIT + SIPA_DEPOSIT,
      operationExecutor: await deployOperationExecutor(l1Client),
    });
    token = portal.token.address;
    depositSubsidy = portal.depositSubsidyAddress.toString() as Address;
    await setDepositSubsidyConfig(l1Client, depositSubsidy, SUBSIDY);
    await waitForL1(l1Client, await portal.token.write.mint([depositSubsidy, SUBSIDY_POT]));

    relay = await RelayStack.deploy(rollupSetup, {
      admin: alice,
      relayerPrivateKey,
      allowance: ALLOWANCE,
      tipCaps: TIP_CAPS,
    });
    // A deposit SIPA of the rollup's factory reaches the portal through the factory's forwarding table.
    await addTestForwardingTableRows(
      l1Client,
      relay.publicClient as PublicClient,
      rollupSetup.forwardingTable.toString() as Address,
      {
        rows: [{ token, portal: portal.portal.address.toString() as Address }],
        fees: defaultForwardingTableFees(rollupSetup.sipaFactories),
      },
    );
    await relay.sponsorFunctions([
      {
        target: depositSubsidy,
        selector: selectorOf(DepositSubsidyAbi, 'deployAndSweepForSubsidy'),
        maxGasLimit: SWEEP_MAX_GAS_LIMIT,
      },
      {
        target: depositSubsidy,
        selector: selectorOf(DepositSubsidyAbi, 'sweepForSubsidy'),
        maxGasLimit: SWEEP_MAX_GAS_LIMIT,
      },
      {
        target: relay.withdrawalAdapter,
        selector: selectorOf(RelayWithdrawalAdapterAbi, 'withdraw4'),
        maxGasLimit: RELAY_GAS_LIMITS.withdrawal,
      },
    ]);
    await relay.fundSponsor(SPONSOR_FUNDING);
    await portal.depositAndStore(alice, L2_DEPOSIT);
    await relay.passSponsorChangeDelay();

    // The Aztec L1 deploy pays tips of about 50 gwei. The relayer bids the recent tip, so blocks without tips come
    // first: the relayer then bids anvil's 1 gwei floor, a twentieth of the base fee.
    await setNextL1BaseFee(rollupSetup, L1_BASE_FEE_WEI, { mine: true });
    releaseBaseFee = await holdL1BaseFee(rollupSetup, L1_BASE_FEE_WEI);
    relay.startRelayer();
  }, TIMEOUT);

  afterAll(async () => {
    await releaseBaseFee?.();
    await relay?.stop();
    await rollupSetup?.teardown();
  });

  /** The relayer's payout for a request that ran: the gas its call used at the price of its L1 block, and the tip. */
  const expectedPayout = async (
    request: ReturnType<typeof relayRequest>,
    executed: NonNullable<Awaited<ReturnType<RelayStack['callExecuted']>>>,
  ) => {
    const { baseFeePerGas } = await l1Client.getBlock({ blockNumber: executed.blockNumber });
    const gas = gasPayment(
      request,
      executed.args.gasUsed!,
      baseFeePerGas!,
      await relay.ethPerFeeAsset(executed.blockNumber),
    );
    expect(gas).toBeGreaterThan(0n);
    return gas + request.relayTip;
  };

  it('sweeps a funded SIPA through the relay, credits the deposit on L2 and pays the relayer from the vault', async () => {
    const mark = stageClock('deposit sweep');
    const publicClient = relay.publicClient as PublicClient;
    const depositSIPAFactory = rollupSetup.depositSIPAFactory.toString() as Address;
    const beneficiary = l1Client.account.address;
    const row = await readForwardingTableRow(
      publicClient,
      rollupSetup.forwardingTable.toString() as Address,
      token,
      depositSIPAFactory,
    );
    expect(isAddressEqual(row!.beneficiary, beneficiary)).toBe(true);
    const sweepTip = row!.sweepTip;
    expect(sweepTip).toBeGreaterThan(0n);

    // The sender's side: a SIPA for Bob, funded on L1 before it has code.
    const sharedSecretSalt = Fr.random();
    const recoveryCommitment = deriveRecoveryCommitment(Fr.random(), EthAddress.fromString(beneficiary));
    const intentData = encodeDepositIntentData(
      bytesToHex((await computeRecipientCommitment(sharedSecretSalt, bob)).toBuffer()),
    );
    const intentHash = keccak256(intentData);
    const cloneArgs = { intentHash, recoveryCommitment: recoveryCommitment.toString() as Hex, resweepable: true };
    const sipa = await predictSIPA(publicClient, depositSIPAFactory, cloneArgs);
    await expectNoContractCode(l1Client, sipa);
    await waitForL1(l1Client, await portal.token.write.transfer([sipa, SIPA_DEPOSIT]));

    const balances = async () => ({
      portal: await portal.getPortalBalance(),
      beneficiary: await portal.getPublicTokenBalance(EthAddress.fromString(beneficiary)),
      pot: await portal.getPublicTokenBalance(portal.depositSubsidyAddress),
      relayerToken: await portal.getPublicTokenBalance(EthAddress.fromString(relay.relayerAddress)),
      relayerAztec: await relay.aztecBalance(relay.relayerAddress),
      ledger: await relay.ledgerBalance(),
    });
    const before = await balances();

    // The wallet's side: the SIPA event for Bob, `subscribe`, and the relay request of the sweep, in one L2 tx.
    const { interactions, requests } = await buildSipaSweepRelays(
      portal.contract,
      { ...relay.relayFor(alice), tipRecipient: beneficiary },
      {
        recipient: bob,
        sharedSecretSalt,
        resweepable: true,
        intentHash,
        sipa,
        deployed: false,
        sipaFactory: depositSIPAFactory,
        intent: SipaIntent.Deposit,
        deployArgs: { ...cloneArgs, implementation: await readSIPAImplementation(publicClient, depositSIPAFactory) },
        intentData,
        proofs: '0x',
        chainId: BigInt(l1Client.chain.id),
        routes: [{ token, portal: portal.portal.address.toString() as Address, depositSubsidy }],
      },
    );
    expect(requests).toHaveLength(1);
    const [{ id, operation, quote }] = requests;
    const request = relayRequest(relay.sponsor.address, operation, quote);
    expect(isAddressEqual(request.target, depositSubsidy)).toBe(true);
    mark('request built', { id, quote });
    const { receipt: requestReceipt } = await new BatchCall(rollupSetup.context.wallet, interactions).send({
      from: alice,
    });
    mark('L2 request mined', { txHash: requestReceipt.txHash.toString(), block: requestReceipt.blockNumber });
    // The ledger took the request's maximum cost from the sponsor.
    expect(await relay.ledgerBalance()).toBe(before.ledger - relayRequestMaxCost(quote));

    // The relayer runs the sweep once the request is in a block, before any proof.
    const executed = await retryUntil(() => relay.callExecuted(id), 'the relayer running the sweep', 120, 0.5);
    const sweepReceipt = await l1Client.getTransactionReceipt({ hash: executed.transactionHash });
    mark('L1 execution mined', {
      txHash: executed.transactionHash,
      gasUsed: sweepReceipt.gasUsed,
      callGasUsed: executed.args.gasUsed,
    });
    expect(await rollupSetup.context.aztecNode.getBlockNumber('proven')).toBeLessThan(requestReceipt.blockNumber!);
    expect(isAddressEqual(sweepReceipt.from, relay.relayerAddress)).toBe(true);
    expect(isAddressEqual(sweepReceipt.to!, relay.executor)).toBe(true);

    // The sweep deployed the SIPA, paid its tip to the table's beneficiary and deposited the rest in the portal.
    const credited = SIPA_DEPOSIT - sweepTip;
    const swept = await balances();
    await expectContractCode(l1Client, sipa);
    expect(await portal.getPublicTokenBalance(EthAddress.fromString(sipa))).toBe(0n);
    expect(swept.portal).toBe(before.portal + credited);
    expect(swept.beneficiary).toBe(before.beneficiary + sweepTip);
    // The subsidy pays only its own operation executor, so the relay drew nothing from the pot.
    expect(swept.pot).toBe(before.pot);
    expect(swept.relayerToken).toBe(before.relayerToken);
    expect(await portal.getPublicTokenBalance(EthAddress.fromString(relay.executor))).toBe(0n);
    // The vault pays only once the request is proven.
    expect(swept.relayerAztec).toBe(before.relayerAztec);

    // Bob's side: the deposit that the sweep made is his on L2.
    const deposit = OxidePortalContract.parseDepositEvent(sweepReceipt, portal.portal.address);
    expect(deposit?.amount).toBe(credited);
    await rollupSetup.makeInboxMessageConsumable(deposit!.messageKey);
    await portal.storeDeposit(bob, credited, sharedSecretSalt, deposit!.leafIndex);
    expect(await portal.getPrivateBalance(bob)).toBe(credited);
    mark('deposit credited on L2');

    await rollupSetup.waitForReceiptProven(requestReceipt);
    mark('request proven');
    const claimed = await retryUntil(() => relay.claimed(id), 'the relayer claiming its payout', 120, 0.5);
    const claimReceipt = await l1Client.getTransactionReceipt({ hash: claimed.transactionHash });
    mark('claim mined', {
      txHash: claimed.transactionHash,
      gasUsed: claimReceipt.gasUsed,
      payment: claimed.args.payment,
    });
    expect(claimed.args.payment).toBe(await expectedPayout(request, executed));
    expect(await relay.aztecBalance(relay.relayerAddress)).toBe(before.relayerAztec + claimed.args.payment!);
  });

  it('finalizes an exit whose TEE signature anchors the unproven checkpoint of its burn, in a second tx', async () => {
    const mark = stageClock('plain exit');
    const { aztecNode, wallet } = rollupSetup.context;
    const recipient = EthAddress.random();
    const relayerAztec = await relay.aztecBalance(relay.relayerAddress);

    // Tx 1: the burn, with no relayer tip, because the vault pays the relayer.
    const burn = await portal.withdraw(alice, recipient, EXIT_AMOUNT, 0n);
    mark('burn mined', { txHash: burn.receipt.txHash.toString(), block: burn.receipt.blockNumber });

    // The TEE signs at the archive of the burn's own checkpoint, which is on L1 and not proven.
    const provenAtSigning = await rollupSetup.rollup.getProvenCheckpointNumber();
    const exit = await buildRelayExit(
      portal,
      aztecNode,
      relay.publicClient as PublicClient,
      relay.withdrawalAdapter,
      relay.relayFor(alice),
      burn.withdrawals[0],
    );
    const { id, operation, quote } = exit.request;
    expect((await aztecNode.getBlock(BlockNumber(burn.receipt.blockNumber!)))!.checkpointNumber).toBe(
      exit.anchorCheckpoint,
    );
    expect(provenAtSigning).toBeLessThan(exit.anchorCheckpoint);
    mark('TEE signed at the unproven checkpoint', {
      anchorCheckpoint: exit.anchorCheckpoint,
      provenCheckpoint: provenAtSigning,
      quote,
    });
    // Until the proof, the portal refuses the signed withdrawal for its checkpoint alone, before it reads the Outbox.
    const noWitness = { epoch: 0n, numCheckpointsInEpoch: 0n, leafIndex: 0n, path: [] };
    const refusal = await l1Client.call({ to: relay.withdrawalAdapter, data: relayExitCalldata(exit, noWitness) }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(refusal).toBeInstanceOf(BaseError);
    expect(JSON.stringify((refusal as BaseError).walk())).toContain(
      toFunctionSelector('OxidePortal__UnprovenCheckpoint()').slice(2),
    );

    // Tx 2: the relay request, with the withdrawal's message of the burn tx as its precondition.
    expect(operation.precondition?.txHash?.equals(burn.receipt.txHash)).toBe(true);
    const { receipt: requestReceipt } = await new BatchCall(wallet, exit.interactions).send({ from: alice });
    mark('L2 request mined', { id, txHash: requestReceipt.txHash.toString(), block: requestReceipt.blockNumber });

    // The call consumes the burn's message, so the relayer holds it back until the proof.
    await sleep(5_000);
    expect(await relay.callExecuted(id)).toBeUndefined();
    expect(await portal.getPublicTokenBalance(recipient)).toBe(0n);

    await rollupSetup.waitForReceiptProven(requestReceipt);
    mark('burn and request proven', { provenCheckpoint: await rollupSetup.rollup.getProvenCheckpointNumber() });
    const executed = await retryUntil(() => relay.callExecuted(id), 'the relayer finalizing the exit', 120, 0.5);
    const exitReceipt = await l1Client.getTransactionReceipt({ hash: executed.transactionHash });
    mark('L1 execution mined', {
      txHash: executed.transactionHash,
      to: exitReceipt.to,
      gasUsed: exitReceipt.gasUsed,
      callGasUsed: executed.args.gasUsed,
    });
    expect(isAddressEqual(exitReceipt.from, relay.relayerAddress)).toBe(true);
    // The portal took the signature that the TEE made before the proof, and paid the recipient in full.
    expect(await portal.portal.isWithdrawalSpent(Buffer32.fromString(exit.withdrawalId))).toBe(true);
    expect(await portal.getPublicTokenBalance(recipient)).toBe(EXIT_AMOUNT);
    expect(await portal.getPublicTokenBalance(EthAddress.fromString(relay.relayerAddress))).toBe(0n);

    const claimed = await retryUntil(() => relay.claimed(id), 'the relayer claiming its payout', 120, 0.5);
    mark('claim mined', { txHash: claimed.transactionHash, payment: claimed.args.payment });
    const request = relayRequest(relay.sponsor.address, operation, quote);
    expect(claimed.args.payment).toBe(await expectedPayout(request, executed));
    expect(await relay.aztecBalance(relay.relayerAddress)).toBe(relayerAztec + claimed.args.payment!);
  });
});
