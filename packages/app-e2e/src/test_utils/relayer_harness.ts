import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { TimeoutError } from '@aztec-labs/foundation/error';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';

import {
  type AztecNodeRpcServer,
  startAztecNodeRpcServer,
  startProverNodeAdminRpcServer,
  stopAztecNodeRpcServer,
} from '@oxide/end-to-end/dest/src/test_utils/aztec_node_rpc.js';
import type { RegisteredTeeSigner } from '@oxide/oxide-client/types.js';

import {
  LogCursorSources,
  type PendingL1Operation,
  type RunConfig,
  type SqliteStateStore,
  openSqliteStateStore,
  runRelayer,
} from '@obsidion/oxide-relayer/index.js';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Hex } from 'viem';
import { expect } from 'vitest';

import type { Portal } from './portal/portal.js';
import type { AppRollupRoot } from './rollup/rollup_setup.js';

export type RelayerDecision = 'executed' | 'unprofitable';

export interface RelayerHarnessDeployment {
  chainId: bigint;
  label: string;
  portal: string;
  l2Token: string;
  token: string;
  rollupVersion: bigint;
  nameRegistry: string;
  accountMetadataRegistry: string;
  depositSIPAFactory: string;
  broadcaster: string;
  enclaveUrl: string;
  depositSubsidy: string;
  proverSubsidy: string;
  plainWithdrawalExecutor: string;
  operationExecutor: string;
  fpcFunder: string;
  fpcBeneficiary?: string;
  fees?: Record<string, unknown>;
}

export interface RelayerHarnessStartArgs {
  rollupSetup: AppRollupRoot;
  tempDirPrefix: string;
  relayerPrivateKey: Hex;
  deployment: RelayerHarnessDeployment;
  historical?: RelayerHarnessDeployment[];
  config: Omit<
    RunConfig,
    'deploymentEnvManifestUrl' | 'portal' | 'excludePortals' | 'aztecNodeUrl' | 'state' | 'sdnUrl'
  >;
  teeSigner?: RegisteredTeeSigner;
  teeSignerFor?: (portal: EthAddress) => RegisteredTeeSigner | undefined;
  serveProverNode?: boolean;
}

const SDN_FIXTURE = readFileSync(new URL('../../../watcher-lib/src/sanctions/fixtures/sdn.xml', import.meta.url));

const STATE_PATH_TEMPLATE = 'state-{portal}.sqlite';

const PROVER_NODE_API_KEY = 'e2e-prover-node-api-key';

export class RelayerHarness {
  private stopped = false;

  private constructor(
    readonly store: SqliteStateStore,
    readonly historicalStores: SqliteStateStore[],
    private readonly errorState: { error: unknown },
    private readonly dir: string,
    private readonly envVar: string,
    private readonly previousPrivateKey: string | undefined,
    private readonly nodeHttpServer: AztecNodeRpcServer,
    private readonly proverNodeHttpServer: AztecNodeRpcServer | undefined,
    private readonly sdnServer: Server,
    private readonly shutdownRelayer: AbortController,
    private readonly relayerPromise: Promise<void>,
  ) {}

  static async start(args: RelayerHarnessStartArgs): Promise<RelayerHarness> {
    const harness = await RelayerHarness.launch(args);
    if (!args.config.modes.includes('l1-operations')) {
      return harness;
    }
    const cursorKey = {
      source: LogCursorSources.l1OperationBroadcaster,
      address: AztecAddress.fromStringUnsafe(args.deployment.broadcaster),
    };
    try {
      await retryUntil(
        async () => {
          harness.assertHealthy();
          return (await harness.store.getL2Cursor(cursorKey)) !== undefined;
        },
        "the relayer's first read of broadcasts",
        60,
        0.1,
      );
    } catch (err) {
      await harness.stop();
      throw err;
    }
    return harness;
  }

  private static async launch(args: RelayerHarnessStartArgs): Promise<RelayerHarness> {
    const dir = await mkdtemp(path.join(os.tmpdir(), args.tempDirPrefix));
    const stateTemplate = path.join(dir, STATE_PATH_TEMPLATE);
    const deploymentEnvManifestPath = path.join(dir, 'deployment-env-manifest.json');
    const historical = args.historical ?? [];
    const stores: SqliteStateStore[] = [];
    let nodeHttpServer: AztecNodeRpcServer | undefined;
    let proverNodeHttpServer: AztecNodeRpcServer | undefined;
    let sdnServer: Server | undefined;
    const envVar = args.config.signer.privateKeyEnvVar;
    const previousPrivateKey = process.env[envVar];

    try {
      for (const deployment of [args.deployment, ...historical]) {
        stores.push(
          await openSqliteStateStore(stateTemplate.replace('{portal}', deployment.portal.toLowerCase()), {
            chainId: deployment.chainId,
            portal: deployment.portal,
            l2Token: deployment.l2Token,
            rollupVersion: deployment.rollupVersion,
            broadcaster: deployment.broadcaster,
          }),
        );
      }
      await writeRelayerDeploymentEnvManifest(deploymentEnvManifestPath, args.deployment, historical);
      nodeHttpServer = await startAztecNodeRpcServer(args.rollupSetup);
      if (args.serveProverNode) {
        proverNodeHttpServer = await startProverNodeAdminRpcServer(args.rollupSetup, PROVER_NODE_API_KEY);
      }
      sdnServer = await startSdnFixtureServer();
      process.env[envVar] = args.relayerPrivateKey;

      const shutdownRelayer = new AbortController();
      const errorState = { error: undefined as unknown };
      const relayerConfig: RunConfig = {
        ...args.config,
        deploymentEnvManifestUrl: deploymentEnvManifestPath,
        portal: EthAddress.fromString(args.deployment.portal),
        excludePortals: [],
        aztecNodeUrl: nodeHttpServer.url,
        ...(proverNodeHttpServer
          ? { proverNodeUrl: proverNodeHttpServer.url, proverNodeApiKey: PROVER_NODE_API_KEY }
          : {}),
        state: { backend: 'sqlite', sqlitePath: stateTemplate },
        sdnUrl: sdnFixtureUrl(sdnServer),
      };
      const relayerPromise = runRelayer(relayerConfig, {
        shutdownSignal: shutdownRelayer.signal,
        teeSigner: args.teeSigner,
        teeSignerFor: args.teeSignerFor,
      }).catch((err: unknown) => {
        errorState.error = err;
      });

      const [store, ...historicalStores] = stores;
      return new RelayerHarness(
        store,
        historicalStores,
        errorState,
        dir,
        envVar,
        previousPrivateKey,
        nodeHttpServer,
        proverNodeHttpServer,
        sdnServer,
        shutdownRelayer,
        relayerPromise,
      );
    } catch (err) {
      await cleanupRelayerHarness({
        stores,
        dir,
        envVar,
        previousPrivateKey,
        nodeHttpServer,
        proverNodeHttpServer,
        sdnServer,
      });
      throw err;
    }
  }

  get proverNodeUrl(): string | undefined {
    return this.proverNodeHttpServer?.url;
  }

  assertHealthy(): void {
    if (this.errorState.error instanceof Error) {
      throw this.errorState.error;
    }
    if (this.errorState.error) {
      throw new Error('Relayer failed with a non-Error rejection');
    }
  }

  async waitForOperation(
    operationId: Hex,
    predicate: (row: PendingL1Operation) => boolean = () => true,
    store: SqliteStateStore = this.store,
  ): Promise<PendingL1Operation> {
    return await retryUntil(
      async () => {
        this.assertHealthy();
        const row = await store.getPendingL1Operation(operationId);
        return row && predicate(row) ? row : undefined;
      },
      `L1 operation ${operationId}`,
      180,
      1,
    );
  }

  async waitForDecision(
    operationId: Hex,
    { after = Date.now(), store = this.store }: { after?: number; store?: SqliteStateStore } = {},
  ): Promise<RelayerDecision> {
    let deferredAt: number | undefined;
    let last: PendingL1Operation | undefined;
    const describeRow = (row: PendingL1Operation | undefined) =>
      row
        ? `status ${row.status}, reason ${row.lastReason}, attempts ${row.attempts}, ` +
          `checked at ${row.lastCheckedAt?.toISOString()}`
        : 'not stored';
    try {
      return await retryUntil(
        async (): Promise<RelayerDecision | undefined> => {
          this.assertHealthy();
          const row = (last = await store.getPendingL1Operation(operationId));
          if (row?.status === 'executed') {
            return 'executed';
          }
          if (row?.status === 'dropped' || row?.status === 'blocked') {
            throw new Error(`L1 operation ${operationId} left the relayer's decision: ${describeRow(row)}`);
          }
          const checkedAt = row?.lastCheckedAt?.getTime();
          if (row?.status !== 'pending' || checkedAt === undefined || checkedAt <= after) {
            return undefined;
          }
          if (row.lastReason !== 'unprofitable') {
            deferredAt = undefined;
            return undefined;
          }
          if (deferredAt !== undefined && checkedAt > deferredAt) {
            return 'unprofitable';
          }
          deferredAt ??= checkedAt;
          return undefined;
        },
        `the relayer's decision on L1 operation ${operationId}`,
        180,
        1,
      );
    } catch (err) {
      if (err instanceof TimeoutError) {
        throw new Error(`No decision on L1 operation ${operationId}; last seen: ${describeRow(last)}`);
      }
      throw err;
    }
  }

  async expectNeverStored(operationId: Hex, sentinelId: Hex, store: SqliteStateStore = this.store): Promise<void> {
    await this.waitForOperation(sentinelId, row => row.status === 'executed', store);
    expect(await store.getPendingL1Operation(operationId)).toBeUndefined();
  }

  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.shutdownRelayer.abort();
    await this.relayerPromise;
    await cleanupRelayerHarness({
      stores: [this.store, ...this.historicalStores],
      dir: this.dir,
      envVar: this.envVar,
      previousPrivateKey: this.previousPrivateKey,
      nodeHttpServer: this.nodeHttpServer,
      proverNodeHttpServer: this.proverNodeHttpServer,
      sdnServer: this.sdnServer,
    });
  }
}

type RelayerManifestEntry = Omit<RelayerHarnessDeployment, 'chainId'>;

type RelayerManifestInput = Partial<RelayerManifestEntry> &
  Pick<RelayerManifestEntry, 'portal' | 'rollupVersion' | 'token'>;

const RELAYER_MANIFEST_FILLER: Omit<RelayerManifestEntry, 'portal' | 'rollupVersion' | 'token'> = {
  label: 'local',
  l2Token: AztecAddress.ZERO.toString(),
  nameRegistry: EthAddress.ZERO.toString(),
  accountMetadataRegistry: EthAddress.ZERO.toString(),
  depositSIPAFactory: EthAddress.ZERO.toString(),
  broadcaster: AztecAddress.ZERO.toString(),
  enclaveUrl: '',
  depositSubsidy: EthAddress.ZERO.toString(),
  proverSubsidy: EthAddress.ZERO.toString(),
  plainWithdrawalExecutor: EthAddress.ZERO.toString(),
  operationExecutor: EthAddress.ZERO.toString(),
  fpcFunder: EthAddress.ZERO.toString(),
};

export function relayerDeploymentAt(
  portal: string,
  rollupSetup: AppRollupRoot,
  overrides: Partial<RelayerHarnessDeployment> & Pick<RelayerHarnessDeployment, 'token'>,
): RelayerHarnessDeployment {
  const { l1Client, rollupVersion } = rollupSetup.context.deployL1ContractsValues;
  return {
    ...RELAYER_MANIFEST_FILLER,
    chainId: BigInt(l1Client.chain.id),
    portal,
    rollupVersion: BigInt(rollupVersion),
    ...overrides,
  };
}

export function relayerDeploymentFor(
  portal: Portal,
  rollupSetup: AppRollupRoot,
  overrides: Partial<RelayerHarnessDeployment> = {},
): RelayerHarnessDeployment {
  return relayerDeploymentAt(portal.portal.address.toString(), rollupSetup, {
    l2Token: portal.contract.address.toString(),
    token: portal.token.address,
    nameRegistry: rollupSetup.nameRegistry.toString(),
    depositSIPAFactory: rollupSetup.depositSIPAFactory.toString(),
    proverSubsidy: portal.proverSubsidyAddress.toString(),
    plainWithdrawalExecutor: portal.plainWithdrawalExecutor.address.toString(),
    ...overrides,
  });
}

async function writeRelayerDeploymentEnvManifest(
  deploymentEnvManifestPath: string,
  entry: RelayerManifestInput,
  historical: RelayerManifestInput[] = [],
): Promise<void> {
  const deployments: ReturnType<typeof manifestDeployment>[] = [];
  for (const deployment of [
    manifestDeployment(entry),
    ...historical.map(item => ({ ...manifestDeployment(item), withdrawalProtocol: 'l1-operation' })),
  ]) {
    const sameLabel = deployments.find(item => item.label === deployment.label);
    if (sameLabel) {
      sameLabel.bridges.push(...deployment.bridges);
      Object.assign(
        sameLabel,
        'withdrawalProtocol' in deployment ? { withdrawalProtocol: deployment.withdrawalProtocol } : {},
      );
    } else {
      deployments.push(deployment);
    }
  }
  await writeFile(deploymentEnvManifestPath, JSON.stringify({ schemaVersion: '5', deployments }, null, 2));
}

function manifestDeployment(entry: RelayerManifestInput) {
  const deployment: RelayerManifestEntry = { ...RELAYER_MANIFEST_FILLER, ...entry };
  return {
    label: deployment.label,
    rollupVersion: String(deployment.rollupVersion),
    enclaveUrl: deployment.enclaveUrl,
    nameRegistry: deployment.nameRegistry,
    accountMetadataRegistry: deployment.accountMetadataRegistry,
    depositSIPAFactory: deployment.depositSIPAFactory,
    l2Broadcaster: deployment.broadcaster,
    operationExecutor: deployment.operationExecutor,
    ...(deployment.fees ? { fees: deployment.fees } : {}),
    bridges: [
      {
        ...(deployment.fpcBeneficiary ? { fpcBeneficiary: deployment.fpcBeneficiary } : {}),
        portal: deployment.portal,
        l2Token: deployment.l2Token,
        token: deployment.token,
        depositSubsidy: deployment.depositSubsidy,
        proverSubsidy: deployment.proverSubsidy,
        plainWithdrawalExecutor: deployment.plainWithdrawalExecutor,
        fpcFunder: deployment.fpcFunder,
      },
    ],
  };
}

async function cleanupRelayerHarness(args: {
  stores: SqliteStateStore[];
  dir: string;
  envVar: string;
  previousPrivateKey: string | undefined;
  nodeHttpServer: AztecNodeRpcServer | undefined;
  proverNodeHttpServer: AztecNodeRpcServer | undefined;
  sdnServer: Server | undefined;
}): Promise<void> {
  if (args.previousPrivateKey === undefined) {
    delete process.env[args.envVar];
  } else {
    process.env[args.envVar] = args.previousPrivateKey;
  }
  if (args.nodeHttpServer) {
    await stopAztecNodeRpcServer(args.nodeHttpServer);
  }
  if (args.proverNodeHttpServer) {
    await stopAztecNodeRpcServer(args.proverNodeHttpServer);
  }
  args.sdnServer?.close();
  for (const store of args.stores) {
    await store.close();
  }
  await rm(args.dir, { recursive: true, force: true });
}

async function startSdnFixtureServer(): Promise<Server> {
  const server = createServer((_, res) => res.end(SDN_FIXTURE));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

function sdnFixtureUrl(server: Server): string {
  const { port } = server.address() as { port: number };
  return `http://127.0.0.1:${port}/SDN.XML`;
}
