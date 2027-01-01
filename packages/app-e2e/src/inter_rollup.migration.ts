// The inter-rollup migration tests. For every source in `packages/migration-lib/migration/sources.json`, they move
// user funds from that old deployment to the destination and spend them there.
//
// The source runs as a separate process from its own pinned artifact, with its own Aztec version. The test talks to it
// only through the protocol of `@obsidion/migration-lib`: L1 addresses, chain data and calldata, as in production.
// Everything on this side is the destination: this checkout's rollup, portals and wallet flows, and aztec-relay's
// relayer, which runs each L1 call that a user asks for on the RelayLedger.
//
// Run it with `packages/migration-lib/migration/test.sh`.
import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import { TestERC20Abi } from '@oxide/l1-contracts';

import { readRecordUpdateResult } from '@obsidion/app-client/record_update.js';
import { EntryPointAbi } from '@obsidion/l1-contracts/abis/EntryPoint.js';
import { getUserRecord } from '@obsidion/l1-contracts/account_metadata_registry.js';
import { CANONICAL_ENTRY_POINT_V08 } from '@obsidion/l1-contracts/entrypoint.js';
import { readMetadataStateHash } from '@obsidion/l1-contracts/registration_controller.js';
import type { Result } from '@obsidion/migration-lib/protocol.js';
import {
  type RequiredScenario,
  ScenarioChecklist,
  migrationPath,
  noteCount,
  requiredScenarios,
} from '@obsidion/migration-lib/scenarios.js';
import { parseSourceList, selectSources } from '@obsidion/migration-lib/source_list.js';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  keccak256,
  zeroAddress,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  REPLAY_ERROR,
  readCanonicalRollup,
  readPortalOwner,
  readPortalState,
  replayErrorName,
  switchCanonicalRollup,
} from './test_utils/inter_rollup/cutover.js';
import {
  type DestinationCommitment,
  type DestinationDeposit,
  type DestinationPortal,
  Destinations,
} from './test_utils/inter_rollup/destinations.js';
import {
  type DirectMigration,
  deployDirectMigration,
  migratedEvents,
} from './test_utils/inter_rollup/direct_migration.js';
import { type MigrationContext, migrationLogger, step } from './test_utils/inter_rollup/migration_step.js';
import {
  type SourcePortal,
  buildDirectRecovery,
  buildRecovery,
  recoveryGasLimit,
  seedParams,
} from './test_utils/inter_rollup/recovery.js';
import { SourceProcess } from './test_utils/inter_rollup/source_process.js';
import {
  MetadataMigrationHarness,
  type NameRecord,
  nameNotificationContentHash,
} from './test_utils/migration/metadata_migration.js';
import { RelayHarness } from './test_utils/relay/relay_harness.js';
import { RollupSetup } from './test_utils/rollup/rollup_setup.js';

const TIMEOUT = 40 * 60_000;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_LIST = parseSourceList(
  JSON.parse(readFileSync(join(REPO_ROOT, 'packages/migration-lib/migration/sources.json'), 'utf8')),
);
const SOURCES = selectSources(SOURCE_LIST, process.env.OXIDE_MIGRATION_SOURCES);
const RUN_DIR = process.env.OXIDE_MIGRATION_LOG_DIR ?? join(tmpdir(), `oxide-migration-${Date.now()}`);
const ARTIFACT_BASE_URL = process.env.OXIDE_MIGRATION_ARTIFACT_BASE_URL ?? SOURCE_LIST.artifactBaseUrl;
const CACHE_DIR = process.env.OXIDE_MIGRATION_CACHE_DIR ?? join(homedir(), '.cache', 'oxide-migration');

if (SOURCES.length === 0) {
  throw new Error('The source list names no source, so the migration tests would test nothing');
}

describe.each(SOURCES)('migration from $id', source => {
  const required = requiredScenarios(source);
  const checklist = new ScenarioChecklist(required);
  const context: MigrationContext = { source: source.id, logDir: join(RUN_DIR, source.id) };
  /**
   * The L1 account that each withdrawal scenario's user withdraws to. The test holds the key, as the user's wallet
   * does.
   */
  const withdrawalRecipients = new Map<string, PrivateKeyAccount>(
    required.filter(s => s.recovery === 'withdrawal').map(s => [s.id, privateKeyToAccount(generatePrivateKey())]),
  );
  /** The recovery calls that ran, with their scenario and the source portal they called, for the end-state checks. */
  const executed: { scenario: RequiredScenario; calldata: Hex; portal: Address }[] = [];
  /** The source portals that a direct scenario migrates from. */
  const directPortals = [...new Set(required.filter(s => migrationPath(s) === 'direct').map(s => s.portal))];
  /** The destination's migration executor for each source portal in `directPortals`, by portal label. */
  const directMigrations = new Map<string, DirectMigration>();

  let dest: RollupSetup;
  let publicClient: PublicClient;
  let sourceProcess: SourceProcess | undefined;
  let sourcePortals: Map<string, SourcePortal>;
  let detectedBeforeFinalization: Result<'detectWithdrawals'>['withdrawals'];
  let destinations: Destinations;
  /** The source user of each scenario, as the source derived it. */
  let sourceOwners: Map<string, string>;
  let sourceRollupVersion: bigint;
  let sharedRegistry: Address;
  /** The name layout on the destination, for the scenarios that rewrite a name record. Made on first use. */
  let names: MetadataMigrationHarness | undefined;
  /** aztec-relay on the destination rollup. Its relayer runs every recovery, sweep and record update. */
  let relay: RelayHarness | undefined;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    // The runner starts without the destination, so a bad source fails before the destination starts.
    sourceProcess = await step(context, 'start the source runner', () =>
      SourceProcess.open(source, required, {
        artifactBaseUrl: ARTIFACT_BASE_URL,
        cacheDir: CACHE_DIR,
        logDir: context.logDir,
        repoRoot: REPO_ROOT,
      }),
    );
    const runner = sourceProcess;
    // A scenario that names more notes than one proof holds must still need more than one proof for this source.
    expect(Math.max(...required.map(noteCount))).toBeGreaterThan(runner.hello.maxNotesPerRefund);

    dest = await step(context, 'start the destination rollup', () =>
      RollupSetup.create({
        accounts: { amount: 1 + 2 * required.length },
        // Automine does not prove. While the source rollup works on the shared L1, a narrow proof window would let
        // L1 time prune the destination's unproven blocks.
        setupOptions: { aztecProofSubmissionEpochs: 16 },
      }),
    );
    publicClient = createPublicClient({ transport: http(getL1RpcUrl(dest)) });
    const { l1Client } = dest.context.deployL1ContractsValues;

    const deployment = await step(context, 'start the source deployment on the shared L1', () =>
      runner.call('start', {
        l1RpcUrl: getL1RpcUrl(dest),
        l1ChainId: String(l1Client.chain.id),
        portals: source.portals.map(label => ({ label })),
      }),
    );
    expect(deployment.portals.map(p => p.label)).toEqual(source.portals);
    sourcePortals = new Map(
      deployment.portals.map(p => [
        p.label,
        {
          portal: getAddress(p.portal),
          underlying: getAddress(p.underlying),
          plainWithdrawalExecutor: p.plainWithdrawalExecutor ? getAddress(p.plainWithdrawalExecutor) : undefined,
        },
      ]),
    );
    const registry = getAddress(deployment.registry);
    sharedRegistry = registry;
    sourceRollupVersion = BigInt(deployment.rollupVersion);

    await step(context, 'seed the source funds', async () => {
      const seeded = await runner.call('seed', {
        scenarios: required.map(s => seedParams(s, () => withdrawalRecipients.get(s.id)!.address)),
      });
      sourceOwners = new Map(seeded.scenarios.map(s => [s.id, s.owner]));
    });

    await step(context, 'refuse a non-owner freeze while the source rollup is canonical', async () => {
      await expect(runner.call('freeze', { portal: source.portals[0] })).rejects.toThrow(/RollupStillCanonical/);
    });

    await step(context, 'make the destination rollup canonical in the shared Registry', async () => {
      expect(getAddress(await readCanonicalRollup(publicClient, registry))).toBe(getAddress(deployment.rollup));
      await switchCanonicalRollup(dest, publicClient, registry);
      expect(getAddress(await readCanonicalRollup(publicClient, registry))).toBe(getAddress(dest.rollup.address));
      // The test reads each source portal's binding on L1 itself.
      for (const { portal, underlying } of sourcePortals.values()) {
        const state = await readPortalState(publicClient, portal);
        expect(getAddress(state.registry)).toBe(registry);
        expect(getAddress(state.rollup)).toBe(getAddress(deployment.rollup));
        expect(getAddress(state.underlying)).toBe(underlying);
      }
    });

    destinations = await step(context, 'deploy the destination portals on the shared Registry', async () => {
      const deployed = await Destinations.deploy(dest, publicClient, {
        underlyings: [...sourcePortals.values()].map(p => p.underlying),
        registry,
      });
      for (const { portal } of deployed.deployment.portals) {
        expect((await portal.portal.getRegistry()).toChecksumString()).toBe(registry);
        expect((await portal.portal.getRollup()).toChecksumString()).toBe(getAddress(dest.rollup.address));
      }
      return deployed;
    });

    // The destination deploys each migration executor before the freeze, so a user can migrate from the freeze on.
    // Every executor names the first portal's underlying as its payout token, as in production the sUSDS executor
    // names DAI.
    const payoutToken = sourcePortals.get(source.portals[0])!.underlying;
    for (const label of directPortals) {
      await step(context, `deploy the MigrationExecutor of source portal ${label}`, async () => {
        const { portal, underlying } = sourcePortals.get(label)!;
        const destinationPortal = destinations.forUnderlying(underlying).portal.portal.address.toString() as Address;
        directMigrations.set(
          label,
          await deployDirectMigration(dest, { sourcePortal: portal, destinationPortal, payoutToken }),
        );
      });
    }

    for (const [label, { portal }] of sourcePortals) {
      await step(context, `freeze source portal ${label} as a non-owner`, async () => {
        const { txHash } = await runner.call('freeze', { portal: label });
        const receipt = await publicClient.getTransactionReceipt({ hash: txHash as Hex });
        const state = await readPortalState(publicClient, portal);
        expect(receipt.status).toBe('success');
        expect(getAddress(receipt.to!)).toBe(portal);
        const owner = await readPortalOwner(publicClient, portal);
        if (owner) {
          expect(getAddress(receipt.from)).not.toBe(getAddress(owner));
        }
        expect(state.frozen).toBe(true);
      });
    }

    await step(context, 'read the frozen source chain from the live source node', async () => {
      // Prod keeps the source node running after the cutover, so the source reads the frozen chain from it.
      const captured = await runner.call('capture', { readFrom: 'live-node' });
      // The frozen chain that every recovery reads must hold the archive that each portal stored on L1 at the freeze.
      for (const { portal } of sourcePortals.values()) {
        const state = await readPortalState(publicClient, portal);
        expect(captured.frozenChain.archiveRoot).toBe(state.freezeArchive);
        expect(BigInt(captured.frozenChain.checkpointNumber)).toBe(state.freezeCheckpointNumber);
      }
      const noteScenarios = required.filter(s => s.recovery === 'frozen-notes');
      expect(captured.discovered.map(d => d.id).sort()).toEqual(noteScenarios.map(s => s.id).sort());
      for (const scenario of noteScenarios) {
        const found = captured.discovered.find(d => d.id === scenario.id)!;
        expect(found.noteCount).toBe(noteCount(scenario));
        expect(BigInt(found.amount)).toBe(scenario.amount);
      }
    });

    await step(context, 'detect every in-flight withdrawal in the frozen chain', async () => {
      ({ withdrawals: detectedBeforeFinalization } = await runner.call('detectWithdrawals', {}));
      expect(detectedBeforeFinalization.map(withdrawalKey).sort()).toEqual(
        required
          .filter(s => s.recovery === 'withdrawal')
          .map(expectedWithdrawalKey)
          .sort(),
      );
      expect(detectedBeforeFinalization.every(w => !w.settled)).toBe(true);
    });

    // The relayer needs no enclave: the source signs each recovery, and no relay releases a burn.
    relay = await step(context, 'start aztec-relay on the destination rollup', () => RelayHarness.start(dest));
  }, TIMEOUT);

  afterAll(async () => {
    try {
      await relay?.stop();
    } finally {
      try {
        // A runner that does not exit cleanly fails the run.
        await sourceProcess?.close();
      } finally {
        await dest?.teardown();
      }
    }
  }, TIMEOUT);

  function withdrawalKey(w: { portal: string; recipient: string; amount: string; relayerTip: string }): string {
    return `${w.portal}:${getAddress(w.recipient)}:${w.amount}:${w.relayerTip}`;
  }

  function expectedWithdrawalKey(s: RequiredScenario): string {
    const recipient = withdrawalRecipients.get(s.id)!.address;
    return withdrawalKey({ portal: s.portal, recipient, amount: String(s.amount), relayerTip: String(s.relayerTip) });
  }

  /**
   * Runs one direct scenario: the source builds a refund to the destination's `MigrationExecutor`, a relayer runs it
   * on the frozen source portal, and the user claims the whole amount on the destination. There is no SIPA, so no sweep
   * fee, and the refund pays no tip.
   */
  async function runDirectScenario(
    scenario: RequiredScenario & { index: number },
    destination: DestinationPortal,
    users: [AztecAddress, AztecAddress],
    scenarioContext: MigrationContext,
  ) {
    if (scenario.record === 'user-op') {
      // The record update goes first, as in the wallet's upgrade. The refunds do not wait for it.
      await runRecordUpdate(scenario, destination, users[0], scenarioContext);
    }
    const migration = directMigrations.get(scenario.portal)!;
    const destinationPortal = destination.portal.portal.address.toString() as Address;
    const commitment = await step(scenarioContext, 'derive the destination recipient commitment', () =>
      destinations.prepareCommitment(destination, users[0]),
    );
    const calls = await buildDirectRecovery(
      sourceProcess!,
      sourcePortals.get(scenario.portal)!,
      scenario,
      { commitment, migration },
      scenarioContext,
    );
    await step(scenarioContext, 'a relayer runs the migration on the frozen source portal', async () => {
      const portalReceivedBefore = await destinations.receivedBy(destination.underlying, destinationPortal);
      const [txHash] = await relayRecovery(scenario, users[0], calls);
      // The executor deposited the whole amount into the destination portal of the asset, in the relayer's transaction.
      expect(await migratedEvents(publicClient, migration, commitment.recipientCommitment)).toEqual([
        { migrated: scenario.amount, relayerTip: 0n, tipRecipient: zeroAddress, txHash },
      ]);
      expect((await destinations.receivedBy(destination.underlying, destinationPortal)) - portalReceivedBefore).toBe(
        scenario.amount,
      );
    });
    await claimAndSpend(scenarioContext, commitment, scenario.amount, users);
  }

  /**
   * The user rewrites the name record with one zero-fee user operation that the account's passkey signs, before the
   * funds move. A relayer runs it, and the account pays nothing.
   */
  async function runRecordUpdate(
    scenario: RequiredScenario & { index: number },
    destination: DestinationPortal,
    user: AztecAddress,
    scenarioContext: MigrationContext,
  ) {
    names ??= await MetadataMigrationHarness.forDestination(dest, sharedRegistry, relay!);
    const harness = names;
    const sourceUser = AztecAddress.fromStringUnsafe(sourceOwners.get(scenario.id)!);
    const record = await step(scenarioContext, 'register the name of the user, with a passkey', () =>
      harness.prepareNameRecord({
        schema: 'current',
        accountIndex: scenario.index,
        // The user's name record points at the source deployment before the migration.
        source: {
          recipient: sourceUser,
          rollupVersion: sourceRollupVersion,
          operatorL2Address: sourceUser,
          portal: sourcePortals.get(scenario.portal)!.portal,
        },
        token: destination.underlying,
        destination: destination.portal,
        recipient: user,
        passkey: true,
      }),
    );
    await step(scenarioContext, 'a relayer runs the record update', async () => {
      const fromBlock = await publicClient.getBlockNumber();
      const { update, requestId } = await harness.sendRecordUpdate(record);
      const { txHash } = await relay!.waitForExecution(requestId);
      const result = await readRecordUpdateResult(publicClient, update, { fromBlock });
      if (result.status !== 'succeeded') {
        throw new Error(`The record update reported ${result.status}`);
      }
      expect(result.recordHeld).toBe(true);
      expect(result.txHash).toBe(txHash);
      await harness.logRecordUpdateGas(txHash, update, `${source.id}-${scenario.id}`);
      // The account paid nothing.
      const [execution] = await publicClient.getContractEvents({
        address: CANONICAL_ENTRY_POINT_V08,
        abi: EntryPointAbi,
        eventName: 'UserOperationEvent',
        args: { userOpHash: update.userOpHash },
        fromBlock,
      });
      expect(execution.args.actualGasCost).toBe(0n);
    });
    await step(scenarioContext, 'check that the user rewrote the name record on the destination', () =>
      checkNameRecord(record, user),
    );
  }

  /**
   * `app` asks for each call of `scenario`'s recovery on the RelayLedger, in a transaction of its own as the wallet
   * does, and waits for the relayer to run it on the frozen source portal. Returns the L1 transaction of each call.
   */
  async function relayRecovery(scenario: RequiredScenario, app: AztecAddress, calls: Hex[]): Promise<Hex[]> {
    const { portal } = sourcePortals.get(scenario.portal)!;
    const txHashes: Hex[] = [];
    for (const [index, calldata] of calls.entries()) {
      const gasLimit = recoveryGasLimit(scenario, index, sourceProcess!.hello.maxNotesPerRefund);
      const { requestId } = await relay!.request(app, { to: portal, data: calldata }, { gasLimit });
      const { txHash, callGas } = await relay!.waitForExecution(requestId);
      // The forge relay suite measures each limit on mock verifiers and adds the verifier's gas. This line gives the gas
      // of the real call.
      migrationLogger.info(
        `migration-relay-gas source=${source.id} scenario=${scenario.id} flow=${scenario.recovery} ` +
          `callGas=${callGas} gasLimit=${gasLimit} tx=${txHash}`,
      );
      // The end-state test replays each call on the source portal.
      executed.push({ scenario, calldata, portal });
      txHashes.push(txHash);
    }
    return txHashes;
  }

  /**
   * Finds the destination deposit of `deposit` with its exact `credited` amount, claims it, and spends a settled note.
   */
  async function claimAndSpend(
    scenarioContext: MigrationContext,
    deposit: DestinationCommitment,
    credited: bigint,
    [user, counterparty]: [AztecAddress, AztecAddress],
  ) {
    const { destination } = deposit;
    const destDeposit = await step(
      scenarioContext,
      'find the destination deposit with its exact credited amount',
      async () => {
        const found = await destinations.findDeposit(deposit);
        expect(found.amount).toBe(credited);
        return found;
      },
    );
    await step(scenarioContext, 'claim the deposit on the destination and spend a settled note', async () => {
      const { portal } = destination;
      await dest.makeInboxMessageConsumable(destDeposit.key);
      await portal.storeDeposit(user, credited, deposit.sharedSecretSalt, destDeposit.index);
      const sent = credited / 2n;
      const returned = sent / 2n;
      // The first transfer spends the claimed deposit. The second spends the counterparty's settled note from it.
      await portal.transfer(user, counterparty, sent);
      await portal.transfer(counterparty, user, returned);
      expect(await portal.getPrivateBalance(user)).toBe(credited - sent + returned);
      expect(await portal.getPrivateBalance(counterparty)).toBe(sent - returned);
    });
  }

  /** The destination deposit SIPA that a scenario's recovery pays, with the fee that its sweep keeps. */
  async function prepareDestSipa(
    destination: DestinationPortal,
    user: AztecAddress,
  ): Promise<{ deposit: DestinationDeposit; sweepFee: bigint }> {
    const deposit = await destinations.prepareDeposit(destination, user);
    return {
      deposit,
      sweepFee: await destinations.sweepFee(destinations.deployment.depositSIPAFactory, destination),
    };
  }

  /**
   * Checks that the user's name record on the destination is the new record, and consumes the NamePortal message on
   * L2.
   */
  async function checkNameRecord(migration: NameRecord, user: AztecAddress) {
    const { bootstrap, owner, nameHash, namePortal, controller, destinationRegistry, record, metadata } = migration;
    expect(await getUserRecord(publicClient, destinationRegistry, owner)).toEqual(record);
    expect(await readMetadataStateHash(publicClient, controller, owner)).toBe(keccak256(metadata));
    const notifications = await names!.nameNotifications(migration);
    expect(notifications).toHaveLength(1);
    const [{ args }] = notifications;
    expect(args.nameHash).toBe(nameHash);
    expect(args.l2Recipient).toBe(names!.notification.address.toString());
    expect(args.rollupVersion).toBe(BigInt(dest.context.deployL1ContractsValues.rollupVersion));
    await dest.makeInboxMessageConsumable(Fr.fromString(args.key!));
    const contentHash = nameNotificationContentHash(bootstrap.address, nameHash);
    await names!.notification.methods
      .consume(contentHash, EthAddress.fromString(namePortal), args.index!)
      .send({ from: user });
  }

  it.each(required.map((scenario, index) => ({ ...scenario, index })))(
    '$id: recovers on L1 through a relay, then claims and spends the funds on the destination',
    async scenario => {
      const scenarioContext = { ...context, scenario: scenario.id };
      const { accounts } = dest.context;
      const users: [AztecAddress, AztecAddress] = [accounts[1 + 2 * scenario.index], accounts[2 + 2 * scenario.index]];
      const destination = destinations.forUnderlying(sourcePortals.get(scenario.portal)!.underlying);
      if (migrationPath(scenario) === 'direct') {
        await runDirectScenario(scenario, destination, users, scenarioContext);
        checklist.complete(scenario.id);
        return;
      }
      const { deposit, sweepFee } = await step(scenarioContext, 'derive the destination SIPA', () =>
        prepareDestSipa(destination, users[0]),
      );
      // A withdrawal pays the L1 recipient that the initiation committed to: the user's own account. A refund pays the
      // destination SIPA.
      const userL1 = scenario.recovery === 'withdrawal' ? withdrawalRecipients.get(scenario.id)! : undefined;
      const recipient = userL1 ? getAddress(userL1.address) : deposit.sipa;
      // A refund pays no tip and names its own recipient for it, as the wallet's refund does. A withdrawal pays the tip
      // of its initiation to the account that its finalizer names.
      const tipRecipient = userL1 ? privateKeyToAccount(generatePrivateKey()).address : recipient;
      const calls = await buildRecovery(
        sourceProcess!,
        sourcePortals.get(scenario.portal)!,
        scenario,
        { recipient, tipRecipient },
        scenarioContext,
      );
      const recovered = userL1 ? scenario.amount - scenario.relayerTip : scenario.amount;
      await step(scenarioContext, 'a relayer runs the recovery on the frozen source portal', async () => {
        // For a withdrawal the app is a third party: no source relayer, no request of the burn's own, and not the user.
        await relayRecovery(scenario, userL1 ? accounts[0] : users[0], calls);
        expect(await destinations.receivedBy(destination.underlying, recipient)).toBe(recovered);
        if (userL1) {
          expect(await destinations.receivedBy(destination.underlying, tipRecipient)).toBe(scenario.relayerTip);
        }
      });
      if (userL1) {
        await step(scenarioContext, 'the user moves the withdrawn funds on to the destination SIPA', async () => {
          await dest.context.cheatCodes.eth.setBalance(EthAddress.fromString(userL1.address), 10n ** 18n);
          const wallet = createWalletClient({
            account: userL1,
            chain: dest.context.deployL1ContractsValues.l1Client.chain,
            transport: http(getL1RpcUrl(dest)),
          });
          const hash = await wallet.writeContract({
            address: destination.underlying,
            abi: TestERC20Abi,
            functionName: 'transfer',
            args: [deposit.sipa, recovered],
          });
          expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe('success');
        });
      }
      await step(scenarioContext, 'a relayer sweeps the SIPA into the destination portal', async () => {
        const { requestId } = await relay!.request(users[0], deposit.sweep.call, { gasLimit: deposit.sweep.gasLimit });
        await relay!.waitForExecution(requestId);
      });
      await claimAndSpend(scenarioContext, deposit, recovered - sweepFee, users);
      checklist.complete(scenario.id);
    },
    TIMEOUT,
  );

  it('ran every required scenario', () => {
    checklist.assertComplete();
  });

  it('left nothing in the source portals and nothing for a third party to finalize, and no recovery runs twice', async () => {
    await step(context, 'check the source end state on L1', async () => {
      for (const [label, { portal, underlying }] of sourcePortals) {
        const balance = await publicClient.readContract({
          address: underlying,
          abi: TestERC20Abi,
          functionName: 'balanceOf',
          args: [portal],
        });
        expect({ label, balance }).toEqual({ label, balance: 0n });
      }
      const { withdrawals } = await sourceProcess!.call('detectWithdrawals', {});
      expect(withdrawals.map(withdrawalKey).sort()).toEqual(detectedBeforeFinalization.map(withdrawalKey).sort());
      expect(withdrawals.filter(w => !w.settled)).toEqual([]);
      for (const { scenario, calldata, portal } of executed) {
        const error = await replayErrorName(publicClient, portal, calldata);
        expect({ scenario: scenario.id, error }).toEqual({
          scenario: scenario.id,
          error: REPLAY_ERROR[scenario.recovery],
        });
      }
    });
  });
});
