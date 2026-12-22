import { TestERC20Bytecode } from '@aztec-foundation/l1-artifacts/TestERC20Bytecode';
import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { BatchCall } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import { TestERC20Abi } from '@oxide/l1-contracts';

import { broadcastL1Operation } from '@obsidion/app-client/broadcaster.js';
import { buildMigrationOperation } from '@obsidion/app-client/migration_operation.js';
import { readRecordUpdateResult } from '@obsidion/app-client/record_update.js';
import { EntryPointAbi } from '@obsidion/l1-contracts/abis/EntryPoint.js';
import { getUserRecord } from '@obsidion/l1-contracts/account_metadata_registry.js';
import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';
import { CANONICAL_ENTRY_POINT_V08 } from '@obsidion/l1-contracts/entrypoint.js';
import {
  type BroadcastL1Operation,
  L1OperationCondition,
  computeL1OperationId,
} from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { buildMigrationExecutorCall } from '@obsidion/l1-contracts/migration_executor.js';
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
import { DEFAULT_FLASHBOTS_BLOCK_RANGE, LogCursorSources } from '@obsidion/oxide-relayer/index.js';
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
  MIGRATION_SUBSIDY_FUNDING,
  deployDirectMigration,
  migratedEvents,
  subsidyBalance,
  subsidyPayments,
} from './test_utils/inter_rollup/direct_migration.js';
import { type MigrationContext, migrationLogger, step } from './test_utils/inter_rollup/migration_step.js';
import { SourceProcess } from './test_utils/inter_rollup/source_process.js';
import { FLOOR_CLEARING_ETH_USD, setEthUsdPrice } from './test_utils/l1/gas.js';
import { deploy, getL1PrivateKey } from './test_utils/l1/l1.js';
import {
  MetadataMigrationHarness,
  type NameRecord,
  nameNotificationContentHash,
} from './test_utils/migration/metadata_migration.js';
import { RelayerHarness, relayerDeploymentFor } from './test_utils/relayer_harness.js';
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
const RELAYER_KEY_ENV_VAR = 'OXIDE_E2E_MIGRATION_RELAYER_KEY';
const RECORD_RELAYER_KEY_ENV_VAR = 'OXIDE_E2E_MIGRATION_RECORD_RELAYER_KEY';
const MAX_PRICED_GAS_UNDER_RECEIPT = 2_000n;
const MAX_PRICED_GAS_OVER_RECEIPT = 5_000n;

if (SOURCES.length === 0) {
  throw new Error('The source list names no source, so the migration tests would test nothing');
}

function seedParams(s: RequiredScenario, recipient: () => Address) {
  const base = { id: s.id, portal: s.portal, amount: String(s.amount) };
  switch (s.recovery) {
    case 'frozen-notes':
      return { ...base, recovery: s.recovery, notes: noteCount(s) };
    case 'frozen-deposit':
    case 'unprocessed-deposit':
      return { ...base, recovery: s.recovery };
    case 'withdrawal':
      return { ...base, recovery: s.recovery, recipient: recipient().toLowerCase(), relayerTip: String(s.relayerTip) };
  }
}

describe.each(SOURCES)('migration from $id', source => {
  const required = requiredScenarios(source);
  const checklist = new ScenarioChecklist(required);
  const context: MigrationContext = { source: source.id, logDir: join(RUN_DIR, source.id) };
  const withdrawalRecipients = new Map<string, PrivateKeyAccount>(
    required.filter(s => s.recovery === 'withdrawal').map(s => [s.id, privateKeyToAccount(generatePrivateKey())]),
  );
  const executed: { scenario: RequiredScenario; operation: BroadcastL1Operation; portal: Address }[] = [];
  const directPortals = [...new Set(required.filter(s => migrationPath(s) === 'direct').map(s => s.portal))];
  const directMigrations = new Map<string, DirectMigration>();

  let dest: RollupSetup;
  let publicClient: PublicClient;
  let sourceProcess: SourceProcess | undefined;
  let sourcePortals: Map<string, { portal: Address; underlying: Address; plainWithdrawalExecutor?: Address }>;
  let detectedBeforeFinalization: Result<'detectWithdrawals'>['withdrawals'];
  let destinations: Destinations;
  let sourceOwners: Map<string, string>;
  let sourceRollupVersion: bigint;
  let sharedRegistry: Address;
  let names: MetadataMigrationHarness | undefined;
  let operationExecutor: Address;
  let relayer: RelayerHarness | undefined;
  let recordPayoutToken: Address | undefined;

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    sourceProcess = await step(context, 'start the source runner', () =>
      SourceProcess.open(source, required, {
        artifactBaseUrl: ARTIFACT_BASE_URL,
        cacheDir: CACHE_DIR,
        logDir: context.logDir,
        repoRoot: REPO_ROOT,
      }),
    );
    const runner = sourceProcess;
    expect(Math.max(...required.map(noteCount))).toBeGreaterThan(runner.hello.maxNotesPerRefund);

    dest = await step(context, 'start the destination rollup', () =>
      RollupSetup.create({
        accounts: { amount: 1 + 2 * required.length },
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

    operationExecutor = await step(
      context,
      "deploy the destination relayer's OperationExecutor",
      async () => (await deployOperationExecutor(l1Client)).toString() as Address,
    );

    const subsidyToken = sourcePortals.get(source.portals[0])!.underlying;
    for (const label of directPortals) {
      await step(context, `deploy the MigrationExecutor of source portal ${label} and fund its subsidy`, async () => {
        const { portal, underlying } = sourcePortals.get(label)!;
        const destination = destinations.forUnderlying(underlying);
        const migration = await deployDirectMigration(dest, publicClient, {
          sourcePortal: portal,
          destinationPortal: destination.portal.portal.address.toString() as Address,
          payoutToken: subsidyToken,
          operationExecutor,
        });
        expect(await subsidyBalance(publicClient, migration)).toBe(MIGRATION_SUBSIDY_FUNDING);
        directMigrations.set(label, migration);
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
      const captured = await runner.call('capture', { readFrom: 'live-node' });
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

    await step(context, "start the destination's production relayer", async () => {
      await setEthUsdPrice(dest, FLOOR_CLEARING_ETH_USD);
      const { broadcaster, portals } = destinations.deployment;
      const [pinned, ...others] = portals.map(d =>
        relayerDeploymentFor(d.portal, dest, {
          label: 'destination',
          broadcaster: broadcaster.address.toString(),
          operationExecutor,
          depositSubsidy: d.depositSubsidy,
        }),
      );
      relayer = await RelayerHarness.start({
        rollupSetup: dest,
        tempDirPrefix: `oxide-migration-${source.id}-`,
        relayerPrivateKey: getL1PrivateKey(9),
        teeSignerFor: portal => portals.find(d => d.portal.portal.address.equals(portal))?.portal.signer,
        deployment: pinned,
        historical: others,
        config: {
          ...relayerConfig(),
          signer: { backend: 'env', privateKeyEnvVar: RELAYER_KEY_ENV_VAR },
          allowUnprofitable: false,
        },
      });
    });
  }, TIMEOUT);

  afterAll(async () => {
    try {
      await relayer?.stop();
    } finally {
      try {
        await sourceProcess?.close();
      } finally {
        await dest?.teardown();
      }
    }
  }, TIMEOUT);

  function relayerConfig() {
    return {
      readL1RpcUrl: getL1RpcUrl(dest),
      flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
      modes: ['l1-operations' as const],
      disableSubmission: false,
      l1OperationsPollIntervalMs: 1_000,
      l1OperationsSubmission: { retryBackoffMs: 0, maxPendingAgeMs: 48 * 60 * 60_000 },
    };
  }

  async function startRecordRelayer(): Promise<RelayerHarness> {
    const { l1Client } = dest.context.deployL1ContractsValues;
    recordPayoutToken ??= await deploy(l1Client, TestERC20Abi, TestERC20Bytecode, [
      'Record payout',
      'RECORD',
      l1Client.account.address,
    ]);
    await dest.advanceAndProveEpoch();
    const key = generatePrivateKey();
    await dest.context.cheatCodes.eth.setBalance(EthAddress.fromString(privateKeyToAccount(key).address), 10n ** 18n);
    const [{ portal, depositSubsidy }] = destinations.deployment.portals;
    return RelayerHarness.start({
      rollupSetup: dest,
      tempDirPrefix: `oxide-migration-record-${source.id}-`,
      relayerPrivateKey: key,
      teeSigner: portal.signer,
      deployment: relayerDeploymentFor(portal, dest, {
        label: 'destination',
        broadcaster: destinations.deployment.broadcaster.address.toString(),
        operationExecutor,
        depositSubsidy,
      }),
      config: {
        ...relayerConfig(),
        signer: { backend: 'env', privateKeyEnvVar: RECORD_RELAYER_KEY_ENV_VAR },
        allowUnprofitable: true,
        l1OperationsPayoutTokens: [
          EthAddress.fromString(portal.token.address),
          EthAddress.fromString(recordPayoutToken),
        ],
      },
    });
  }

  function withdrawalKey(w: { portal: string; recipient: string; amount: string; relayerTip: string }): string {
    return `${w.portal}:${getAddress(w.recipient)}:${w.amount}:${w.relayerTip}`;
  }

  function expectedWithdrawalKey(s: RequiredScenario): string {
    const recipient = withdrawalRecipients.get(s.id)!.address;
    return withdrawalKey({ portal: s.portal, recipient, amount: String(s.amount), relayerTip: String(s.relayerTip) });
  }

  function storeOf(destination: DestinationPortal) {
    const index = destinations.deployment.portals.indexOf(destination);
    return index === 0 ? relayer!.store : relayer!.historicalStores[index - 1];
  }

  async function buildRecovery(
    scenario: RequiredScenario,
    recipient: Address,
    scenarioContext: MigrationContext,
  ): Promise<BroadcastL1Operation[]> {
    const sourcePortal = sourcePortals.get(scenario.portal)!;
    const built = await step(scenarioContext, 'build the recovery with the source code', () =>
      sourceProcess!.call('buildRecovery', {
        id: scenario.id,
        recipient: recipient.toLowerCase(),
        relayerTip: String(scenario.relayerTip),
        tipRecipient: operationExecutor.toLowerCase(),
      }),
    );
    if (built.recipient === undefined || built.relayerTip === undefined) {
      throw new Error('The runner did not report the recipient and the tip of a recovery through the plain executor');
    }
    expect(built.recovery).toBe(scenario.recovery);
    expect(getAddress(built.recipient)).toBe(getAddress(recipient));
    expect(BigInt(built.amount)).toBe(scenario.amount);
    expect(BigInt(built.relayerTip)).toBe(scenario.relayerTip);
    expect(getAddress(built.tipRecipient)).toBe(getAddress(operationExecutor));
    if ('executor' in built && sourcePortal.plainWithdrawalExecutor) {
      expect(getAddress(built.executor)).toBe(sourcePortal.plainWithdrawalExecutor);
    }
    const proofs =
      scenario.recovery === 'frozen-notes'
        ? Math.ceil(noteCount(scenario) / sourceProcess!.hello.maxNotesPerRefund)
        : 1;
    expect(built.operations).toHaveLength(proofs);
    return built.operations.map(operation => {
      expect(getAddress(operation.target)).toBe(sourcePortal.portal);
      expect(getAddress(operation.payoutToken)).toBe(sourcePortal.underlying);
      return {
        target: EthAddress.fromString(operation.target),
        payoutToken: EthAddress.fromString(operation.payoutToken),
        calldata: Buffer.from(operation.calldata.slice(2), 'hex'),
        condition: L1OperationCondition.immediate(),
      };
    });
  }

  async function buildDirectRecovery(
    scenario: RequiredScenario,
    commitment: DestinationCommitment,
    migration: DirectMigration,
    scenarioContext: MigrationContext,
  ): Promise<BroadcastL1Operation[]> {
    const sourcePortal = sourcePortals.get(scenario.portal)!;
    const call = buildMigrationExecutorCall({
      executor: EthAddress.fromString(migration.executor),
      recipientCommitment: commitment.recipientCommitment,
      relayerTip: scenario.relayerTip,
    });
    const userPayload = `0x${call.userPayload.toString('hex')}`;
    const built = await step(scenarioContext, 'build the direct migration with the source code', () =>
      sourceProcess!.call('buildRecovery', {
        id: scenario.id,
        tipRecipient: operationExecutor.toLowerCase(),
        executorCall: { executor: migration.executor.toLowerCase(), userPayload },
      }),
    );
    expect(built.recovery).toBe(scenario.recovery);
    expect(BigInt(built.amount)).toBe(scenario.amount);
    expect(getAddress(built.tipRecipient)).toBe(getAddress(operationExecutor));
    if (!('executor' in built)) {
      throw new Error('The runner did not report the executor that its proofs commit to');
    }
    expect(getAddress(built.executor)).toBe(migration.executor);
    expect(built.userPayload).toBe(userPayload);
    expect(built.recipient).toBeUndefined();
    expect(built.operations).toHaveLength(1);
    return built.operations.map(operation => {
      expect(getAddress(operation.target)).toBe(sourcePortal.portal);
      expect(getAddress(operation.payoutToken)).toBe(sourcePortal.underlying);
      return buildMigrationOperation({
        subsidy: EthAddress.fromString(migration.subsidy),
        payoutToken: EthAddress.fromString(migration.payoutToken),
        calldata: operation.calldata as Hex,
      });
    });
  }

  async function runDirectScenario(
    scenario: RequiredScenario & { index: number },
    destination: DestinationPortal,
    users: [AztecAddress, AztecAddress],
    scenarioContext: MigrationContext,
  ) {
    if (scenario.record === 'user-op') {
      await runRecordUpdate(scenario, destination, users[0], scenarioContext);
    }
    const migration = directMigrations.get(scenario.portal)!;
    const sourcePortal = sourcePortals.get(scenario.portal)!.portal;
    const destinationPortal = destination.portal.portal.address.toString() as Address;
    const commitment = await step(scenarioContext, 'derive the destination recipient commitment', () =>
      destinations.prepareCommitment(destination, users[0]),
    );
    const operations = await buildDirectRecovery(scenario, commitment, migration, scenarioContext);
    const migrated = scenario.amount - scenario.relayerTip;
    await step(
      scenarioContext,
      'the destination relayer runs the migration on the frozen source portal through the subsidy',
      async () => {
        const fromBlock = await publicClient.getBlockNumber();
        const potBefore = await subsidyBalance(publicClient, migration);
        const portalReceivedBefore = await destinations.receivedBy(destination.underlying, destinationPortal);
        await relay(destinations.forUnderlying(migration.payoutToken), users[0], operations);
        executed.push(...operations.map(operation => ({ scenario, operation, portal: sourcePortal })));
        expect(await migratedEvents(publicClient, migration, commitment.recipientCommitment)).toEqual([
          { migrated, relayerTip: scenario.relayerTip, tipRecipient: getAddress(operationExecutor) },
        ]);
        expect((await destinations.receivedBy(destination.underlying, destinationPortal)) - portalReceivedBefore).toBe(
          migrated,
        );
        const payments = await subsidyPayments(publicClient, migration, {
          operationExecutor,
          priceFeed: dest.priceFeed.toString() as Address,
          fromBlock,
        });
        expect(payments).toHaveLength(operations.length);
        for (const payment of payments) {
          migrationLogger.info(
            `migration-gas-offset source=${source.id} scenario=${scenario.id} flow=${scenario.recovery} ` +
              `notes=${scenario.recovery === 'frozen-notes' ? noteCount(scenario) : 0} gasUsed=${payment.gasUsed} ` +
              `priced=${payment.pricedGas} delta=${payment.pricedGas - payment.gasUsed} ` +
              `newInboxBucket=${payment.openedInboxBucket} relayerHeldToken=${payment.relayerHeldToken} ` +
              `tx=${payment.txHash}`,
          );
          expect(payment.pricedGas + MAX_PRICED_GAS_UNDER_RECEIPT).toBeGreaterThanOrEqual(payment.gasUsed);
          expect(payment.pricedGas - payment.gasUsed).toBeLessThanOrEqual(MAX_PRICED_GAS_OVER_RECEIPT);
        }
        const paid = payments.reduce((sum, payment) => sum + payment.amount, 0n);
        expect(potBefore - (await subsidyBalance(publicClient, migration))).toBe(paid);
      },
    );
    await claimAndSpend(scenarioContext, commitment, migrated, users);
  }

  async function runRecordUpdate(
    scenario: RequiredScenario & { index: number },
    destination: DestinationPortal,
    user: AztecAddress,
    scenarioContext: MigrationContext,
  ) {
    names ??= await MetadataMigrationHarness.forDestination(dest, sharedRegistry);
    const harness = names;
    const sourceUser = AztecAddress.fromStringUnsafe(sourceOwners.get(scenario.id)!);
    const record = await step(scenarioContext, 'register the name of the user, with a passkey', () =>
      harness.prepareNameRecord({
        schema: 'current',
        accountIndex: scenario.index,
        source: {
          recipient: sourceUser,
          rollupVersion: sourceRollupVersion,
          operatorL2Address: sourceUser,
          portal: sourcePortals.get(scenario.portal)!.portal,
        },
        token: destination.underlying,
        destination: destination.portal,
        recipient: user,
        executor: EthAddress.fromString(operationExecutor),
        passkey: true,
      }),
    );
    await step(scenarioContext, 'a relayer with the profit floor off runs the record update', async () => {
      const recordRelayer = await startRecordRelayer();
      try {
        const fromBlock = await publicClient.getBlockNumber();
        const { update, operationId, receipt } = await harness.sendRecordUpdate(record, {
          payoutToken: recordPayoutToken,
          broadcaster: destinations.deployment.broadcaster,
        });
        expect(await recordRelayer.waitForDecision(operationId)).toBe('executed');
        const result = await readRecordUpdateResult(publicClient, update, { fromBlock });
        if (result.status !== 'succeeded') {
          throw new Error(`The record update reported ${result.status}`);
        }
        expect(result.recordHeld).toBe(true);
        await harness.logRecordUpdateGas(result.txHash, update, `${source.id}-${scenario.id}`);
        const [execution] = await publicClient.getContractEvents({
          address: CANONICAL_ENTRY_POINT_V08,
          abi: EntryPointAbi,
          eventName: 'UserOperationEvent',
          args: { userOpHash: update.userOpHash },
          fromBlock,
        });
        expect(execution.args.actualGasCost).toBe(0n);
        const tx = await publicClient.getTransaction({ hash: result.txHash });
        expect(getAddress(tx.to!)).toBe(getAddress(operationExecutor));
        const payout = await publicClient.readContract({
          address: recordPayoutToken!,
          abi: TestERC20Abi,
          functionName: 'balanceOf',
          args: [tx.from],
        });
        expect(payout).toBe(0n);
        recordRelayer.assertHealthy();
        await dest.waitForReceiptProven(receipt);
        const cursorKey = {
          source: LogCursorSources.l1OperationBroadcaster,
          address: destinations.deployment.broadcaster.address,
        };
        for (const store of [relayer!.store, ...relayer!.historicalStores]) {
          await retryUntil(
            async () => ((await store.getL2Cursor(cursorKey))?.blockNumber ?? 0n) >= BigInt(receipt.blockNumber!),
            'the relayer of the suite scanning the record update',
            120,
            1,
          );
          expect(await store.getPendingL1Operation(operationId)).toBeUndefined();
        }
      } finally {
        await recordRelayer.stop();
      }
    });
    await step(scenarioContext, 'check that the user rewrote the name record on the destination', () =>
      checkNameRecord(record, user),
    );
  }

  async function relay(destination: DestinationPortal, from: AztecAddress, operations: BroadcastL1Operation[]) {
    await new BatchCall(
      dest.context.wallet,
      operations.map(operation => broadcastL1Operation(destinations.deployment.broadcaster, operation)),
    ).send({ from });
    for (const operation of operations) {
      expect(await relayer!.waitForDecision(computeL1OperationId(operation), { store: storeOf(destination) })).toBe(
        'executed',
      );
    }
  }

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
      await portal.transfer(user, counterparty, sent);
      await portal.transfer(counterparty, user, returned);
      expect(await portal.getPrivateBalance(user)).toBe(credited - sent + returned);
      expect(await portal.getPrivateBalance(counterparty)).toBe(sent - returned);
    });
  }

  async function prepareDestSipa(
    destination: DestinationPortal,
    user: AztecAddress,
  ): Promise<{ deposit: DestinationDeposit; sweepFee: bigint }> {
    const deposit = await destinations.prepareDeposit(destination, user, { operationExecutor });
    return {
      deposit,
      sweepFee: await destinations.sweepFee(destinations.deployment.depositSIPAFactory, destination),
    };
  }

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
    '$id: recovers on L1 through the destination relayer, then claims and spends the funds on the destination',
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
      const userL1 = scenario.recovery === 'withdrawal' ? withdrawalRecipients.get(scenario.id)! : undefined;
      const recipient = userL1 ? getAddress(userL1.address) : deposit.sipa;
      const operations = await buildRecovery(scenario, recipient, scenarioContext);
      const tips = BigInt(operations.length) * scenario.relayerTip;
      const recovered = scenario.amount - tips;
      await step(scenarioContext, 'the destination relayer runs the recovery on the frozen source portal', async () => {
        const tipsBefore = await destinations.receivedBy(destination.underlying, operationExecutor);
        await relay(destination, userL1 ? accounts[0] : users[0], operations);
        executed.push(
          ...operations.map(operation => ({ scenario, operation, portal: sourcePortals.get(scenario.portal)!.portal })),
        );
        expect(await destinations.receivedBy(destination.underlying, recipient)).toBe(recovered);
        expect((await destinations.receivedBy(destination.underlying, operationExecutor)) - tipsBefore).toBe(tips);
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
      await step(scenarioContext, 'the destination relayer sweeps the SIPA into the destination portal', () =>
        relay(destination, users[0], [deposit.sweep]),
      );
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
      for (const { scenario, operation, portal } of executed) {
        const error = await replayErrorName(publicClient, portal, `0x${operation.calldata.toString('hex')}`);
        expect({ scenario: scenario.id, error }).toEqual({
          scenario: scenario.id,
          error: REPLAY_ERROR[scenario.recovery],
        });
      }
    });
  });
});
