import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { TxExecutionResult, TxHash, TxStatus } from '@aztec-labs/stdlib/tx';

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Address, createPublicClient, http, keccak256, parseAbi, stringToHex } from 'viem';
import { namehash } from 'viem/ens';

import { type BridgeReceipt, bridgeUnit, readBridge } from '../bridge/bridge_receipt.js';
import { type BridgesFile, type OxideDeployment, oxideDeployment, peripheryBridgesFile } from '../bridge/bridges_file.js';
import { type BridgeSeed, parseSeed } from '../bridge/parse_bridge_seed.js';
import { type ChannelReceipt, channelUnit } from '../channel/channel_record.js';
import { playgroundSelection } from '../deployment/playground_recipe.js';
import { type FeatureRecord, featureUnit } from '../feature/feature_record.js';
import { createdContractName } from '../feature/feature_seed.js';
import { type FeesRecord, feesUnit } from '../fees/fees.js';
import {
  type ForwardingTableReceipt,
  bridgeRole,
  forwardingTableUnit,
  rowKeyPattern,
} from '../forwarding_table/forwarding_table.js';
import { deploymentAztecNode } from '../lib/aztec_node.js';
import {
  address,
  bytes32,
  cleanCommit,
  output,
  parseJson,
  record,
  requireValue,
  root,
  run,
  stringField,
} from '../lib/commands.js';
import { type ChainIdentity, deployEnvironment, environmentChain, requireSameL2 } from '../lib/environment.js';
import { l1Rpc, l2Node, registryL2, requirePlaygroundNodeL2 } from '../lib/l2.js';
import { playgroundPeriphery } from '../lib/periphery_context.js';
import { pcr0Hash } from '../lib/release_schema.js';
import { type CatalogRef, catalogBytesRef, catalogPath } from '../lib/s3_catalog_store.js';
import { parseUnitId } from '../lib/unit_id.js';
import {
  type Candidate,
  type Current,
  type Requires,
  type Store,
  type UnitSpec,
  buildRecord,
  dependency,
  parseRecord,
  parseRevisionRef,
  planRevision,
  publishRevision,
  readCurrent,
  readRecord,
  requireCurrentRevision,
  requireSatisfied,
  s3Store,
  sameIdentity,
  sameRef,
  unitDirectory,
} from '../lib/unit_record.js';
import type { DeploymentProof } from '../lib/unit_result.js';
import { type AccountsReceipt, accountsUnit } from '../names/accounts.js';
import {
  type NameCoreReceipt,
  nameCoreSeed,
  nameCoreSipaFactories,
  nameCoreTableRows,
  nameCoreUnit,
} from '../names/name_core.js';
import { feeTokenRow, planRowWrites } from '../names/table_rows.js';
import { type OperatorReceipt, operatorGatewayUrl, operatorUnit, readOperatorEntry, resolveOperator } from '../resolver/operator.js';
import { type PlaygroundContext, playgroundPublicationOrigins, playgroundResolverRuntime, readServingResolver, verifyPlaygroundResolver } from '../resolver/playground_runtime.js';
import { deletedEntryValues } from './entry_diff.js';
import { playgroundReleaseTimestamp, publishPlaygroundCandidate } from './playground_publication.js';
import { type ServingRelayer, servingRelayer } from './serving_relayer.js';

type Json = Record<string, unknown>;

// A bridge deployment may carry a channel; an app deployment always does. An entry has a channel when it carries
// `withdrawalProtocol: 'l1-operation'`.
export const deploymentTypes = ['oxide-bridge', 'oxide-app'] as const;
export type DeploymentType = (typeof deploymentTypes)[number];

const zeroAddress = `0x${'0'.repeat(40)}`;
// The warning an app entry carries while its funded-deposit smoke step has not run, because no relayer served it.
export const skippedDepositWarning = 'funded-deposit-smoke-skipped';
// The warning an app entry carries while its names smoke did not run, because the environment holds no key of the
// accounts' domain owner, so the smoke could not register its test name.
export const skippedNamesWarning = 'names-smoke-skipped';
// The reason a smoke gives for a deposit step that it skipped because nothing broadcasts the funded SIPA on L2.
export const noSipaBroadcasterReason = 'no-sipa-broadcaster';

// The fields of one bridge of a deployment: its Portal, its token and the periphery bound to that Portal.
export type BridgeFields = {
  // The forwarding-table row of the bridge; absent on a bridge deployment, which has no table.
  key?: string;
  bridgeId: string;
  deployedAtBlock: string;
  token: string;
  underlying: string;
  // The runtime code hash of the underlying token, from the bridge seed.
  underlyingCodeHash: string;
  portal: string;
  // The runtime code hash of the Portal, from its creation proof.
  portalCodeHash: string;
  l2Token: string;
  l2TokenImmutables: Record<string, unknown>;
  // The FPC funder and the ClaimFPC that it pays. A bridge without a funder omits them, which the relayer reads as no
  // funder.
  fpcFunder?: string;
  fpcBeneficiary?: string;
  fpcBeneficiarySalt?: string;
  proverSubsidy: string;
  withdrawalSubsidy: string;
  // The Portal's default executor: withdrawals with the plain payload, the refunds and the withdrawal fee use it.
  plainWithdrawalExecutor: string;
  // A second executor of the Portal, which reads the packed stablecoin payload, and its own withdrawal subsidy. Absent
  // until the bridge revision deploys it.
  stablecoinWithdrawalExecutor?: string;
  stablecoinWithdrawalSubsidy?: string;
  firstProverProofSubmitter: string;
  frozenNotesRefundVerifier: string;
  frozenDepositsRefundVerifier: string;
  unprocessedDepositRefundVerifier: string;
  frozenNotesRefundVkSha256: string;
  frozenDepositsRefundVkSha256: string;
  unprocessedDepositRefundVkSha256: string;
  // The deposit subsidy of the bridge's forwarding-table row, when it has one.
  depositSubsidy?: string;
};

// The fields of one feature of a deployment: its Etherplan project, the bridges it binds by role, the addresses of
// the contracts it deployed and of the contracts that their constructors created (`<id><Getter>`), and the variables
// of its seed.
export type FeatureFields = {
  project: string;
  bridges: Record<string, string>;
  contracts: Record<string, string>;
  variables: Record<string, string | number | boolean>;
};

// The fields every bridge of a deployment shares: the bridge factory, its L2 and the fleet that serves it.
export type BridgeEntry = {
  deploymentId: string;
  deploymentType: DeploymentType;
  warnings: string[];
  gitSha: string;
  deployedAt: string;
  updatedAt: string;
  chainId: string;
  rollupVersion: string;
  teeRegistry: string;
  portalFactory: string;
  // The PortalFactory owner: the `portalOwner` of the deployment root, which deploys each Portal and owns the
  // periphery of each bridge.
  portalOwner: string;
  certManager: string;
  nitroValidator: string;
  pcr0: string;
  enclaveUrl: string;
  bridges: BridgeFields[];
  // Present only when the deployment has features, keyed by feature ID.
  features?: Record<string, FeatureFields>;
  // Present only when the deployment has fees.
  fees?: FeesFields;
};

// The fees of a deployment: the L2 address of the ClaimFPC that the funder bridges to, the fee asset, and the
// contracts. The relayer of the bridge with that FPC calls the funder.
export type FeesFields = {
  id: string;
  fpcBeneficiary: string;
  feeAsset: string;
  feePool: string;
  fpcFunderFeePool: string;
  jar: string;
  releaser: string;
  thresholdSetter: string;
};

export type ChannelEntry = BridgeEntry & {
  operationExecutor: string;
  l2Broadcaster: string;
  withdrawalProtocol: 'l1-operation';
};

export type AppEntry = ChannelEntry & {
  nameRegistry: string;
  accountMetadataRegistry: string;
  registrationController: string;
  namePortal: string;
  depositSIPAFactory: string;
  registrationSIPAFactory: string;
  addPasskeySIPAFactory: string;
  sipaRecoveryProtocol: 'account';
  depositSIPAImplementation: string;
  registrationSIPAImplementation: string;
  addPasskeySIPAImplementation: string;
  // The table that every SIPA of this deployment routes through, and the token that registrations settle in.
  forwardingTable: string;
  feeToken: string;
  sipaResolver: string;
  resolverProofVerifier: string;
  zkTranscriptLib: string;
  accountFactory: string;
  entryPoint: string;
  paymaster: string;
  resolverGatewayUrl: string;
  resolverOperator: string;
  ensDomain: string;
  ensNode: string;
  accountServiceUrl: string;
};

export type Entry = BridgeEntry | ChannelEntry | AppEntry;

export function hasChannel(entry: Entry): entry is ChannelEntry {
  return (entry as Partial<ChannelEntry>).withdrawalProtocol === 'l1-operation';
}

export function isApp(entry: Entry): entry is AppEntry {
  return entry.deploymentType === 'oxide-app';
}

// The fields of a schema 4 entry that moved into its one bridge.
const bridgeFieldNames = [
  'bridgeId',
  'deployedAtBlock',
  'token',
  'underlying',
  'portal',
  'l2Token',
  'fpcFunder',
  'fpcBeneficiary',
  'fpcBeneficiarySalt',
  'proverSubsidy',
  'withdrawalSubsidy',
  'plainWithdrawalExecutor',
  'firstProverProofSubmitter',
  'frozenNotesRefundVerifier',
  'frozenDepositsRefundVerifier',
  'unprocessedDepositRefundVerifier',
  'frozenNotesRefundVkSha256',
  'frozenDepositsRefundVkSha256',
  'unprocessedDepositRefundVkSha256',
  'depositSubsidy',
] as const;

// A schema 4 entry has one bridge, with its fields at the top level. Schema 5 lists the bridges.
export function upgradeEntry<T extends Json>(value: T): T {
  if (Array.isArray(value.bridges)) return value;
  const bridge = Object.fromEntries(bridgeFieldNames.filter(name => name in value).map(name => [name, value[name]]));
  const rest = Object.fromEntries(Object.entries(value).filter(([name]) => !(bridgeFieldNames as readonly string[]).includes(name)));
  return { ...rest, bridges: [bridge] } as unknown as T;
}

// One bridge of a request. A bridge deployment has one bridge under the role `bridge`; an app deployment has the
// bridges of its rows, under `bridge:<key>`.
export type RequestBridge = { key: string | null; ref: CatalogRef };

export type ComposeRequest = {
  deploymentId: string;
  deploymentType: DeploymentType;
  bridges: RequestBridge[];
  channel?: CatalogRef;
  accounts?: CatalogRef;
  nameCore?: CatalogRef;
  forwardingTable?: CatalogRef;
  operator?: CatalogRef;
  fees?: CatalogRef;
  // By feature ID.
  features?: Record<string, CatalogRef>;
};

export type FeatureRecords = { ref: CatalogRef; feature: FeatureRecord };

export type BridgeRecords = { key: string | null; ref: CatalogRef; bridge: BridgeReceipt; seed: BridgeSeed };

// Oxide's half of a deployment comes from its bridges file: the deployment that lists the bridges of the records.
export type Records = {
  request: ComposeRequest;
  environment: string;
  bridges: BridgeRecords[];
  oxide: OxideDeployment;
  bridgesFile: { url: string; sha256: string };
  chain: ChainIdentity;
  channel?: ChannelReceipt;
  accounts?: AccountsReceipt;
  nameCore?: NameCoreReceipt;
  forwardingTable?: ForwardingTableReceipt;
  operator?: OperatorReceipt;
  fees?: FeesRecord;
  features: FeatureRecords[];
};

function equalHex(actual: unknown, expected: unknown): boolean {
  return String(actual).toLowerCase() === String(expected).toLowerCase();
}

export function requestRole(bridge: { key: string | null }): string {
  return bridge.key === null ? 'bridge' : bridgeRole(bridge.key);
}

// The bridge that registrations and the funded smoke deposit use: the fee-token row of an app, or the one bridge of
// a bridge deployment.
export function smokeBridge(records: Records): BridgeRecords {
  if (!records.forwardingTable || !records.nameCore) return records.bridges[0]!;
  const key = feeTokenRow(nameCoreTableRows(records.nameCore), nameCoreSeed(records.nameCore).feeTokenAddress);
  return records.bridges.find(item => item.key === key)!;
}

export type ComposeRefs = {
  bridges?: Record<string, unknown>;
  channel?: unknown;
  accounts?: unknown;
  nameCore?: unknown;
  forwardingTable?: unknown;
  operator?: unknown;
  fees?: unknown;
  features?: Record<string, unknown>;
};

// zk.money composes app deployments: the bridges of its forwarding-table rows, a channel and the name units. Oxide
// composes the deployments of its bridges alone.
export function parseRequest(deploymentId: string, type: string, refs: ComposeRefs, environment: string): ComposeRequest {
  parseUnitId('entry', deploymentId, 'deployment ID');
  requireValue(type === 'oxide-app', `zk.money composes oxide-app deployments, not ${type}`);
  const deploymentType = type as DeploymentType;
  requireValue(
    refs.bridges && refs.channel && refs.accounts && refs.nameCore && refs.forwardingTable && refs.operator,
    'oxide-app takes the row bridges, a channel, accounts, a name-core, a forwarding table and an operator',
  );
  const bridges: (RequestBridge & { id: string })[] = Object.entries(refs.bridges!)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, ref]) => {
      requireValue(rowKeyPattern.test(key), `invalid forwarding-table row key: ${key}`);
      return { key, ...parseRevisionRef(ref, environment, 'bridge') };
    });
  requireValue(bridges.length > 0, 'a deployment has at least one bridge');
  const unit = (value: unknown, kind: 'channel' | 'accounts' | 'nameCore' | 'forwardingTable' | 'operator' | 'fees') =>
    value === undefined ? undefined : parseRevisionRef(value, environment, kind);
  const others = {
    channel: unit(refs.channel, 'channel'),
    accounts: unit(refs.accounts, 'accounts'),
    nameCore: unit(refs.nameCore, 'nameCore'),
    forwardingTable: unit(refs.forwardingTable, 'forwardingTable'),
    operator: unit(refs.operator, 'operator'),
    fees: unit(refs.fees, 'fees'),
  };
  const features = Object.entries(refs.features ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, ref]) => {
      const parsed = parseRevisionRef(ref, environment, 'feature');
      requireValue(parsed.id === parseUnitId('feature', id), `feature reference ${id} is a revision of ${parsed.id}`);
      return parsed;
    });
  const ids = [
    deploymentId,
    ...bridges.map(item => item.id),
    ...Object.values(others).flatMap(item => (item ? [item.id] : [])),
    ...features.map(item => item.id),
  ];
  requireValue(new Set(ids).size === ids.length, 'unit IDs must be distinct across kinds');
  return {
    deploymentId,
    deploymentType,
    bridges: bridges.map(({ key, ref }) => ({ key, ref })),
    ...Object.fromEntries(Object.entries(others).flatMap(([role, item]) => (item ? [[role, item.ref]] : []))),
    ...(features.length ? { features: Object.fromEntries(features.map(item => [item.id, item.ref])) } : {}),
  };
}

// The bridges file of an environment, from its saved copy when OXIDE_BRIDGES_FILE names one.
export function environmentBridgesFile(environment: string): BridgesFile {
  return peripheryBridgesFile(environment);
}

// Checks 1 to 6, 10 to 13 and 16 to 18: everything that reads only catalog records. Each record's parser checks
// that it is on the environment's chain.
export function resolveRecords(
  request: ComposeRequest,
  store: Store,
  operations: { bridgesFile?: (environment: string) => BridgesFile; candidateOperator?: OperatorReceipt } = {},
): Records {
  const environment = store.environment;
  const playground = playgroundPeriphery(environment);
  const chain = environmentChain(environment);
  const bridges: BridgeRecords[] = request.bridges.map(({ key, ref }) => {
    const bridge = readBridge(store, ref);
    requireCurrentRevision(store, bridgeUnit, bridge.id, ref, `bridge ${bridge.id} reference is not its current revision`);
    return { key, ref, bridge, seed: parseSeed(store.fetch(bridge.seed)) };
  });
  const ids = bridges.map(item => item.bridge.id);
  requireValue(new Set(ids).size === ids.length, 'a deployment names a bridge twice');
  const portals = bridges.map(item => item.bridge.portal.toLowerCase());
  requireValue(new Set(portals).size === portals.length, 'two bridges of a deployment have the same Portal');

  // Every bridge of the deployment comes from one deployment of Oxide's bridges file, which still lists it with the
  // Portal, token and code hash its record fixed.
  const first = bridges[0]!.bridge;
  const deploymentId = first.bridgesFile.deploymentId;
  requireValue(
    bridges.every(({ bridge }) => bridge.bridgesFile.deploymentId === deploymentId),
    'the bridges of a deployment come from different deployments of the bridges file',
  );
  const file = (playground ? environmentBridgesFile : operations.bridgesFile ?? environmentBridgesFile)(environment);
  if (playground) {
    const { source } = playground;
    const ids = playgroundSelection(playground).bridges;
    requireValue(
      deploymentId === source.deploymentId && first.rollupVersion === source.rollupVersion &&
        bridges.length === Object.keys(source.bridges).length &&
        bridges.every(
          ({ key, bridge }) =>
            key &&
            ids[key] === bridge.id &&
            equalHex(source.bridges[key]?.portal, bridge.portal) &&
            bridge.bridgesFile.url === file.url &&
            bridge.bridgesFile.sha256 === file.sha256,
        ),
      'composer bridge records do not match the pinned playground source',
    );
  }
  const oxide = oxideDeployment(file, deploymentId);
  for (const { key, bridge } of bridges) {
    const listed = oxide.bridges[key!];
    const sourceBridgeId = playground?.source.bridges[key!]?.bridgeId ?? bridge.id;
    requireValue(
      listed?.bridgeId === sourceBridgeId &&
        equalHex(listed.portal, bridge.portal) &&
        equalHex(listed.portalCodeHash, bridge.portalCodeHash) &&
        equalHex(listed.l2Token, bridge.token),
      `${file.url} no longer lists bridge ${bridge.id} under ${key} with the Portal and token of its record`,
    );
    requireValue(
      equalHex(oxide.teeRegistry, bridge.teeRegistry) && equalHex(oxide.portalFactory, bridge.portalFactory),
      `bridge ${bridge.id} is on another bridge factory than ${deploymentId}`,
    );
    requireSameL2(bridge, first, `bridge ${bridge.id} is on another L2 than ${first.id}`);
  }
  // A feature serves bridges of this deployment on their L2; it binds each by identity, so any revision serves.
  const features: FeatureRecords[] = Object.entries(request.features ?? {}).map(([id, ref]) => {
    const feature = readRecord(store, featureUnit, ref);
    requireCurrentRevision(store, featureUnit, id, ref, `feature ${id} reference is not its current revision`);
    requireSameL2(feature, first, `feature ${id} is on another L2 than the bridges`);
    for (const [role, upstream] of Object.entries(feature.requires)) {
      const as = role.replace(/^bridge:/, '');
      requireValue(
        bridges.some(item => sameIdentity(item.bridge, upstream)),
        `feature ${id} binds ${upstream.id} as ${as}, which is not a bridge of this deployment`,
      );
    }
    return { ref, feature };
  });
  // The fees fund the ClaimFPC of a bridge of this deployment, so that bridge's relayer calls their funder. A bridge
  // without an FPC funder has no ClaimFPC.
  const fees = request.fees && readRecord(store, feesUnit, request.fees);
  if (fees) {
    requireCurrentRevision(store, feesUnit, fees.id, request.fees!, `fees ${fees.id} reference is not their current revision`);
    requireSameL2(fees, first, `fees ${fees.id} are on another L2 than the bridges`);
    requireValue(
      bridges.some(item => item.bridge.claimFpc && equalHex(item.bridge.claimFpc.beneficiary, fees.fpcBeneficiary)),
      `fees ${fees.id} fund the FPC ${fees.fpcBeneficiary}, which no bridge of this deployment has`,
    );
  }
  const records: Records = {
    request,
    environment,
    bridges,
    oxide,
    bridgesFile: { url: file.url, sha256: file.sha256 },
    chain,
    ...(fees ? { fees } : {}),
    features,
  };
  if (!request.channel) return records;

  // A channel serves one L2 and has one revision per ID; it must be the bridges' L2. Its parser already requires
  // the environment's L1 chain.
  const channel = readRecord(store, channelUnit, request.channel);
  for (const { bridge } of bridges) requireSameL2(channel, bridge, `channel is on another L2 than bridge ${bridge.id}`);
  // A feature variable `operationExecutorCodeHash`, such as the one of a migration subsidy, names the code of the
  // channel's executor. The feature pins that hash in its contracts, so only a new feature revision can change it.
  for (const { feature } of features) {
    const codeHash = feature.seed.variables.operationExecutorCodeHash;
    requireValue(
      codeHash === undefined || String(codeHash).toLowerCase() === channel.executor.codeHash.toLowerCase(),
      `feature ${feature.id} names another OperationExecutor code hash than the channel's ` +
        `${channel.executor.codeHash}; set operationExecutorCodeHash in the feature seed to it and deploy the feature again`,
    );
  }
  Object.assign(records, { channel });
  if (!request.accounts || !request.nameCore || !request.forwardingTable || !request.operator) return records;

  const accounts = readRecord(store, accountsUnit, request.accounts);
  const nameCore = readRecord(store, nameCoreUnit, request.nameCore);
  const forwardingTable = readRecord(store, forwardingTableUnit, request.forwardingTable);
  const operator = operations.candidateOperator ?? readRecord(store, operatorUnit, request.operator);
  requireCurrentRevision(store, accountsUnit, accounts.id, request.accounts, "accounts reference is not the accounts' current revision");
  requireCurrentRevision(store, nameCoreUnit, nameCore.id, request.nameCore, "name-core reference is not the name-core's current revision");
  requireCurrentRevision(
    store,
    forwardingTableUnit,
    forwardingTable.id,
    request.forwardingTable,
    "forwarding-table reference is not the forwarding table's current revision",
  );
  if (!operations.candidateOperator)
    requireCurrentRevision(store, operatorUnit, operator.id, request.operator, "operator reference is not the operator's current revision");
  // name-core is bound to its accounts, and its SIPA factories pin the table.
  requireSatisfied(nameCore.requires.accounts, request.accounts, accounts, 'name-core is bound to other accounts');
  nameCoreSipaFactories(nameCore);
  requireSatisfied(
    nameCore.requires.forwardingTable,
    request.forwardingTable,
    forwardingTable,
    'the SIPA factories of name-core pin another forwarding table',
  );
  if (nameCore.requires.channel)
    requireSatisfied(nameCore.requires.channel, request.channel, channel, 'name-core is bound to another channel');
  // The deployment's bridges are the rows that name-core wrote on the table.
  const tableRows = nameCoreTableRows(nameCore);
  const keys = bridges.map(item => item.key!).sort();
  requireValue(
    JSON.stringify(keys) === JSON.stringify(Object.keys(tableRows).sort()),
    `the deployment's bridges (${keys.join(', ')}) are not the forwarding-table rows of name-core ` +
      `(${Object.keys(tableRows).sort().join(', ')})`,
  );
  for (const { key, ref, bridge, seed } of bridges) {
    const row = tableRows[key!]!;
    requireSatisfied(nameCore.requires[bridgeRole(key!)], ref, bridge, `name-core binds another bridge than ${bridge.id} for row ${key}`);
    requireValue(row.bridge === bridge.id, `row ${key} serves another bridge than ${bridge.id}`);
    requireValue(equalHex(row.portal, bridge.portal), `row ${key} routes to another Portal than ${bridge.id}`);
    requireValue(equalHex(row.token, seed.underlyingAddress), `row ${key} lists another token than the Portal holds`);
  }
  feeTokenRow(tableRows, nameCoreSeed(nameCore).feeTokenAddress);
  requireValue(equalHex(forwardingTable.rollupVersion, first.rollupVersion), 'the forwarding table is on another L2');
  // A table that pays the jar of fees needs those fees in the deployment, so the manifest names the funder they pay.
  if (forwardingTable.requires.fees)
    requireValue(
      sameIdentity(forwardingTable.requires.fees, records.fees),
      `the forwarding table pays the jar of ${forwardingTable.requires.fees.id}, which the deployment does not compose`,
    );
  // The operator configured its watcher from this exact name-core revision.
  requireSatisfied(operator.requires.nameCore, request.nameCore, nameCore, 'operator serves another name-core revision');
  requireSatisfied(operator.requires.accounts, request.accounts, accounts, 'operator entry lives in other accounts');
  requireSatisfied(
    operator.requires.forwardingTable,
    request.forwardingTable,
    forwardingTable,
    'operator serves another forwarding table',
  );
  requireValue(sameIdentity(operator.requires.channel, channel), 'operator watches another channel than the entry');
  requireValue(equalHex(operator.entry.forwardingTable, forwardingTable.table), 'operator entry points at another table');
  return Object.assign(records, { accounts, nameCore, forwardingTable, operator });
}

export type LiveState = { warnings: string[] };

export type EntryMeta = { gitSha: string; deployedAt: string; updatedAt: string };

function bridgeFields(records: Records, item: BridgeRecords): BridgeFields {
  const { bridge, key } = item;
  const depositSubsidy = key === null ? undefined : records.nameCore?.depositSubsidies[key];
  return {
    ...(key === null ? {} : { key }),
    bridgeId: bridge.id,
    deployedAtBlock: bridge.deployedAtBlock,
    token: bridge.underlying,
    underlying: bridge.underlying,
    underlyingCodeHash: bridge.underlyingCodeHash,
    portal: bridge.portal,
    portalCodeHash: bridge.portalCodeHash,
    l2Token: bridge.token,
    l2TokenImmutables: bridge.l2TokenImmutables,
    ...(bridge.claimFpc
      ? {
          fpcFunder: bridge.fpcFunder,
          fpcBeneficiary: bridge.claimFpc.beneficiary,
          fpcBeneficiarySalt: bridge.claimFpc.salt,
        }
      : {}),
    proverSubsidy: bridge.proverSubsidy,
    withdrawalSubsidy: bridge.withdrawalSubsidy,
    plainWithdrawalExecutor: bridge.plainWithdrawalExecutor,
    stablecoinWithdrawalExecutor: bridge.stablecoinWithdrawalExecutor,
    stablecoinWithdrawalSubsidy: bridge.stablecoinWithdrawalSubsidy,
    firstProverProofSubmitter: bridge.firstProverProofSubmitter,
    frozenNotesRefundVerifier: bridge.frozenNotesRefundVerifier,
    frozenDepositsRefundVerifier: bridge.frozenDepositsRefundVerifier,
    unprocessedDepositRefundVerifier: bridge.unprocessedDepositRefundVerifier,
    frozenNotesRefundVkSha256: bridge.frozenNotesRefundVkSha256,
    frozenDepositsRefundVkSha256: bridge.frozenDepositsRefundVkSha256,
    unprocessedDepositRefundVkSha256: bridge.unprocessedDepositRefundVkSha256,
    ...(depositSubsidy ? { depositSubsidy } : {}),
  };
}

function featureFields(feature: FeatureRecord): FeatureFields {
  return {
    project: feature.project,
    bridges: Object.fromEntries(
      Object.entries(feature.requires).map(([role, upstream]) => [role.replace(/^bridge:/, ''), upstream.id]),
    ),
    contracts: Object.fromEntries(
      Object.entries(feature.contracts).flatMap(([id, contract]) => [
        [id, contract.address],
        ...contract.created.map(child => [createdContractName(id, child.getter), child.address]),
      ]),
    ),
    variables: feature.seed.variables,
  };
}

function feesFields(fees: FeesRecord): FeesFields {
  return {
    id: fees.id,
    fpcBeneficiary: fees.fpcBeneficiary,
    feeAsset: fees.seed.feeAsset.address,
    feePool: fees.contracts.feePool!.address,
    fpcFunderFeePool: fees.contracts.fpcFunderFeePool!.address,
    jar: fees.jar,
    releaser: fees.releaser,
    thresholdSetter: fees.contracts.feeJarThresholdSetter!.address,
  };
}

// Parses the records into the type's full list of fields.
export function buildEntry(records: Records, live: LiveState, meta: EntryMeta): Entry {
  const { bridges, oxide } = records;
  const first = bridges[0]!.bridge;
  const bridgeEntry: BridgeEntry = {
    deploymentId: records.request.deploymentId,
    deploymentType: records.request.deploymentType,
    warnings: [...live.warnings].sort(),
    gitSha: meta.gitSha,
    deployedAt: meta.deployedAt,
    updatedAt: meta.updatedAt,
    chainId: String(first.l1ChainId),
    rollupVersion: first.rollupVersion,
    teeRegistry: oxide.teeRegistry,
    portalFactory: oxide.portalFactory,
    portalOwner: oxide.portalOwner,
    certManager: oxide.certManager,
    nitroValidator: oxide.nitroValidator,
    pcr0: oxide.pcr0.toLowerCase(),
    // The relayer reads this URL from the public entry.
    enclaveUrl: oxide.enclaveUrl,
    bridges: bridges.map(item => bridgeFields(records, item)),
    ...(records.features.length
      ? { features: Object.fromEntries(records.features.map(({ feature }) => [feature.id, featureFields(feature)])) }
      : {}),
    ...(records.fees ? { fees: feesFields(records.fees) } : {}),
  };
  if (!records.channel) return bridgeEntry;
  const channelEntry: ChannelEntry = {
    ...bridgeEntry,
    operationExecutor: records.channel.executor.address,
    l2Broadcaster: records.channel.broadcaster.address,
    withdrawalProtocol: 'l1-operation',
  };
  if (!records.accounts || !records.nameCore || !records.forwardingTable || !records.operator) return channelEntry;
  const { accounts, nameCore, forwardingTable, operator } = records;
  const sipaFactories = nameCoreSipaFactories(nameCore);
  const publicUrl = stringField(record(operator.runtime, 'operator runtime').public_url, 'resolver public URL', /^https:\/\/[^@]+$/);
  return {
    ...channelEntry,
    nameRegistry: accounts.contracts.nameRegistry,
    accountMetadataRegistry: accounts.contracts.accountMetadataRegistry,
    registrationController: nameCore.contracts.registrationController,
    namePortal: nameCore.contracts.namePortal,
    depositSIPAFactory: sipaFactories.deposit,
    registrationSIPAFactory: sipaFactories.registration,
    addPasskeySIPAFactory: sipaFactories.add_passkey,
    sipaRecoveryProtocol: 'account',
    depositSIPAImplementation: nameCore.contracts.depositSIPA!,
    registrationSIPAImplementation: nameCore.contracts.registrationSIPA!,
    addPasskeySIPAImplementation: nameCore.contracts.addPasskeySIPA!,
    forwardingTable: forwardingTable.table,
    feeToken: nameCoreSeed(nameCore).feeTokenAddress,
    sipaResolver: nameCore.contracts.resolver,
    resolverProofVerifier: nameCore.contracts.resolverVerifier,
    zkTranscriptLib: nameCore.contracts.resolverTranscript,
    accountFactory: accounts.contracts.accountFactory,
    entryPoint: nameCore.contracts.entryPoint,
    paymaster: zeroAddress,
    resolverGatewayUrl: operatorGatewayUrl(publicUrl),
    resolverOperator: operator.operator,
    ensDomain: '',
    ensNode: '',
    accountServiceUrl: '',
  };
}

// The fields the composer relies on; the rest of a stored entry is compared as written. An entry stored before
// schema 5 is read in the schema 5 shape.
function parseStoredEntry(value: unknown, id: string): Entry {
  const entry = upgradeEntry(record(value, 'entry'));
  requireValue(
    (deploymentTypes as readonly unknown[]).includes(entry.deploymentType) &&
      entry.deploymentId === id &&
      typeof entry.deployedAt === 'string' &&
      Array.isArray(entry.warnings) &&
      Array.isArray(entry.bridges) &&
      entry.bridges.length > 0,
    'entry is not a composed deployment entry',
  );
  for (const bridge of entry.bridges as unknown[]) {
    const fields = record(bridge, 'entry bridge');
    stringField(fields.bridgeId, 'entry bridge ID');
    stringField(fields.portal, 'entry Portal', address);
  }
  return entry as unknown as Entry;
}

type EntryBody = Json & { entry: Entry; smoke?: Json };

// The record wraps the public entry as `entry`, so the optional publisher adds only a label and no catalog path
// reaches the public files. A bridge deployment ID stays on the bridge it was first composed with; an app deployment
// ID stays on its accounts, the names of its users. Bridges can join a deployment but never leave it, so a Portal
// that moves needs a new deployment ID. Everything else, such as a new forwarding table or channel, is a revision.
export const entryUnit: UnitSpec<EntryBody> = {
  kind: 'entry',
  stages: ['composed'],
  anchoredBy: requires => (requires.forwardingTable ? ['accounts'] : ['bridge']),
  fixed: () => ({}),
  // Provenance and timestamps alone publish nothing.
  facts: ({ entry: { gitSha: _gitSha, deployedAt: _deployedAt, updatedAt: _updatedAt, ...facts } }) => facts,
  parseBody: (r, { id }) => ({ ...r, entry: parseStoredEntry(r.entry, id) }),
};

// What the entry pins: the exact revision of every unit it composes.
function entryRequires(records: Records): Requires {
  const { request } = records;
  return {
    ...Object.fromEntries(records.bridges.map(item => [requestRole(item), dependency('exact', item.ref, item.bridge)])),
    ...Object.fromEntries(
      records.features.map(({ ref, feature }) => [featureRole(feature.id), dependency('exact', ref, feature)]),
    ),
    ...(request.channel && records.channel ? { channel: dependency('exact', request.channel, records.channel) } : {}),
    ...(request.fees && records.fees ? { fees: dependency('exact', request.fees, records.fees) } : {}),
    ...(request.accounts && records.accounts && request.nameCore && records.nameCore && request.forwardingTable &&
    records.forwardingTable && request.operator && records.operator
      ? {
          accounts: dependency('exact', request.accounts, records.accounts),
          nameCore: dependency('exact', request.nameCore, records.nameCore),
          forwardingTable: dependency('exact', request.forwardingTable, records.forwardingTable),
          operator: dependency('exact', request.operator, records.operator),
        }
      : {}),
  };
}

// The requires role of a deployment's feature.
function featureRole(id: string): string {
  return `feature:${id}`;
}

// The bridge roles of a deployment's requires.
function bridgeRoles(requires: Requires): string[] {
  return Object.keys(requires).filter(role => role === 'bridge' || role.startsWith('bridge:'));
}

export type EntryPlan = { current?: Current<EntryBody>; candidate: Candidate<EntryBody>; changed: boolean };

// What an entry has committed to: a channel brings it into the environment's relayer list, and the app units
// give it names and SIPA addresses. Neither can be taken back.
function level(entry: Entry): number {
  return isApp(entry) ? 2 : hasChannel(entry) ? 1 : 0;
}

// Plans the entry's next revision. It is published only when a field other than provenance changes or a pinned
// revision moves.
export function planEntry(store: Store, records: Records, entry: Entry, smoke?: Json): EntryPlan {
  const id = records.request.deploymentId;
  const current = readCurrent(store, entryUnit, id);
  const requires = entryRequires(records);
  if (current) {
    const stored = current.record.entry;
    requireValue(
      level(entry) >= level(stored),
      `${describe(entry)} would drop what ${describe(stored)} committed to; a channel, names and SIPA addresses cannot be withdrawn`,
    );
    // Users hold notes of every bridge a deployment listed, so a bridge cannot leave it or move under its row. A
    // new bridge for a row is a new deployment.
    for (const role of bridgeRoles(current.record.requires)) {
      requireValue(
        sameIdentity(current.record.requires[role], requires[role]),
        `${current.record.requires[role]!.id} is fixed for ${id} as ${role}; a new bridge for it needs a new deployment ID`,
      );
    }
    // Withdrawals and escrows name a feature's contracts, so a feature cannot leave a deployment once listed.
    for (const role of Object.keys(current.record.requires).filter(name => name.startsWith('feature:'))) {
      requireValue(
        sameIdentity(current.record.requires[role], requires[role]),
        `${current.record.requires[role]!.id} is a feature of ${id}; a deployment cannot drop a feature`,
      );
    }
  } else {
    requireValue(
      !entry.warnings.some(warning => warning.startsWith('portal-frozen')),
      'a Portal is frozen; a new deployment that can only refund is not published',
    );
  }
  const candidate: Candidate<EntryBody> = {
    stage: 'composed',
    requires,
    entry,
    ...(smoke ? { smoke } : {}),
  };
  const { value } = planRevision(store, entryUnit, id, candidate, entryOptions(current));
  return { current, candidate, changed: value !== undefined };
}

function describe(entry: Entry): string {
  return isApp(entry) ? 'an app deployment' : hasChannel(entry) ? 'a bridge with a channel' : 'a bridge';
}

// The first revision's deployment time stays; the current entry must be the one the plan read.
function entryOptions(current: Current<EntryBody> | undefined) {
  return {
    expected: current?.ref ?? null,
    // A revision without a new smoke keeps the evidence of the last one.
    carry: (stored: Current<EntryBody>, next: Candidate<EntryBody>) => ({
      ...next,
      entry: {
        ...next.entry,
        deployedAt: stored.record.entry.deployedAt,
        ...(isApp(next.entry) && isApp(stored.record.entry)
          ? {
              ensDomain: next.entry.ensDomain || stored.record.entry.ensDomain,
              ensNode: next.entry.ensNode || stored.record.entry.ensNode,
            }
          : {}),
      },
      ...(next.smoke || !stored.record.smoke ? {} : { smoke: stored.record.smoke }),
    }),
  };
}

export function publishEntry(store: Store, plan: EntryPlan) {
  return publishRevision(
    store,
    entryUnit,
    plan.candidate.entry.deploymentId,
    plan.candidate,
    entryOptions(plan.current),
  );
}

function cast(rpc: string, args: string[]): string {
  return run('cast', [...args, '--rpc-url', rpc]).stdout.trim();
}

function call(rpc: string, contract: string, signature: string, args: string[] = []): string {
  return cast(rpc, ['call', contract, signature, ...args]);
}

function requireEqual(actual: string, expected: unknown, name: string): void {
  requireValue(equalHex(actual, expected), `${name} differs: ${actual} is not ${String(expected)}`);
}

// The first token of a `cast call` result: cast appends a scientific form to large numbers.
function value(output: string): string {
  return output.split(' ')[0]!;
}

// Checks 7 to 9 for one bridge: Oxide's Portal still runs the code and holds the values that the bridge record fixed,
// its gadgets run the code their creation proofs recorded and point at that Portal, and its warnings.
async function liveBridge(records: Records, item: BridgeRecords, rpc: string, warnings: string[]): Promise<void> {
  const { chain } = records;
  const { bridge, seed } = item;
  requireValue(cast(rpc, ['chain-id']) === String(bridge.l1ChainId), 'L1 RPC chain differs from bridge record');
  requireEqual(cast(rpc, ['block', '0', '--field', 'hash']), bridge.l1GenesisHash, 'L1 genesis');
  const portal = bridge.portal;
  // The bridge's L2 is the rollup the Registry knows for its version.
  const l2 = registryL2(chain.registryAddress, bridge.rollupVersion, rpc);
  requireEqual(l2.rollup, bridge.rollup, 'Registry rollup for the bridge rollup version');
  requireEqual(cast(rpc, ['codehash', portal]), bridge.portalCodeHash, 'Portal code hash');
  for (const [signature, expected, name] of [
    ['TEE_REGISTRY()(address)', bridge.teeRegistry, 'Portal TeeRegistry'],
    ['L2_TOKEN()(bytes32)', bridge.token, 'Portal L2 token'],
    ['UNDERLYING()(address)', seed.underlyingAddress, 'Portal underlying'],
    ['REGISTRY()(address)', chain.registryAddress, 'Portal Registry'],
    ['ROLLUP()(address)', l2.rollup, 'Portal Rollup'],
    ['INBOX()(address)', l2.inbox, 'Portal Inbox'],
    ['OUTBOX()(address)', l2.outbox, 'Portal Outbox'],
    ['ROLLUP_VERSION()(uint256)', bridge.rollupVersion, 'Portal rollup version'],
    ['FROZEN_NOTES_REFUND_VERIFIER()(address)', bridge.frozenNotesRefundVerifier, 'frozen-notes verifier'],
    ['FROZEN_DEPOSITS_REFUND_VERIFIER()(address)', bridge.frozenDepositsRefundVerifier, 'frozen-deposit verifier'],
    [
      'UNPROCESSED_DEPOSIT_REFUND_VERIFIER()(address)',
      bridge.unprocessedDepositRefundVerifier,
      'unprocessed-deposit verifier',
    ],
    ['TX_AMOUNT_CAP()(uint128)', bridge.txAmountCap, 'Portal transaction amount cap'],
    ['RATE()(uint256)', seed.rate, 'Portal rate'],
    ['GLOBAL_LIMIT()(uint256)', seed.globalLimit, 'Portal global limit'],
  ] as [string, unknown, string][])
    requireEqual(value(call(rpc, portal, signature)), expected, name);
  // The gadgets this bridge revision names run the code it recorded and point at this Portal.
  const gadgets = bridge.gadgetDeployment;
  for (const [name, contract, proof, getter, expected] of [
    ['PlainWithdrawalExecutor', bridge.plainWithdrawalExecutor, gadgets.plainWithdrawalExecutor, 'PORTAL()(address)', portal],
    [
      'PlainWithdrawalExecutor',
      bridge.plainWithdrawalExecutor,
      gadgets.plainWithdrawalExecutor,
      'SUBSIDY()(address)',
      bridge.withdrawalSubsidy,
    ],
    [
      'PlainWithdrawalSubsidy',
      bridge.withdrawalSubsidy,
      gadgets.withdrawalSubsidy,
      'EXECUTOR()(address)',
      bridge.plainWithdrawalExecutor,
    ],
    [
      'PlainWithdrawalSubsidy',
      bridge.withdrawalSubsidy,
      gadgets.withdrawalSubsidy,
      'PRICE_FEED()(address)',
      bridge.withdrawalPriceFeed,
    ],
    ...stablecoinWithdrawalChecks(bridge),
  ] as [string, string, DeploymentProof, string, string][]) {
    requireEqual(cast(rpc, ['codehash', contract]), proof.codeHash, `${name} code hash`);
    requireEqual(call(rpc, contract, getter), expected, `${name} ${getter.slice(0, getter.indexOf('('))}`);
  }
  if (bridge.fpcFunder)
    requireEqual(cast(rpc, ['codehash', bridge.fpcFunder]), gadgets.fpcFunder!.codeHash, 'FPC funder code hash');

  if (call(rpc, portal, '$frozen()(bool)') === 'true') warnings.push(`portal-frozen:${bridge.id}`);
  const canonical = call(rpc, chain.registryAddress, 'getCanonicalRollup()(address)');
  if (!equalHex(canonical, bridge.rollup) && !warnings.includes('rollup-not-canonical')) warnings.push('rollup-not-canonical');
}

// The stablecoin withdrawal executor and its subsidy: the code each runs, and the contracts each points at.
function stablecoinWithdrawalChecks(bridge: BridgeRecords['bridge']): [string, string, DeploymentProof, string, string][] {
  const { stablecoinWithdrawalExecutor: executor, stablecoinWithdrawalSubsidy: subsidy, withdrawalPriceFeed } = bridge;
  const { stablecoinWithdrawalExecutor: executorProof, stablecoinWithdrawalSubsidy: subsidyProof } =
    bridge.gadgetDeployment;
  return [
    ['StablecoinWithdrawalExecutor', executor, executorProof, 'PORTAL()(address)', bridge.portal],
    ['StablecoinWithdrawalExecutor', executor, executorProof, 'PRICE_FEED()(address)', withdrawalPriceFeed],
    ['StablecoinWithdrawalSubsidy', subsidy, subsidyProof, 'EXECUTOR()(address)', executor],
    ['StablecoinWithdrawalSubsidy', subsidy, subsidyProof, 'PORTAL()(address)', bridge.portal],
    ['StablecoinWithdrawalSubsidy', subsidy, subsidyProof, 'PRICE_FEED()(address)', withdrawalPriceFeed],
  ];
}

// Every feature contract, and every contract that its constructor created, runs the code its revision recorded.
function liveFeatures(records: Records, rpc: string): void {
  for (const { feature } of records.features) {
    for (const [id, contract] of Object.entries(feature.contracts)) {
      requireEqual(cast(rpc, ['codehash', contract.address]), contract.codeHash, `${feature.id} ${id} code hash`);
      for (const child of contract.created) {
        const name = `${feature.id} ${id}.${child.getter}()`;
        requireEqual(call(rpc, contract.address, `${child.getter}()(address)`), child.address, name);
        requireEqual(cast(rpc, ['codehash', child.address]), child.codeHash, `${name} code hash`);
      }
    }
  }
}

// The fee contracts run the code their revision recorded, and the jar still pays the FeePool through the setter.
function liveFees(records: Records, rpc: string): void {
  const { fees } = records;
  if (!fees) return;
  for (const [id, contract] of Object.entries(fees.contracts))
    requireEqual(cast(rpc, ['codehash', contract.address]), contract.codeHash, `${fees.id} ${id} code hash`);
  requireEqual(call(rpc, fees.jar, 'releaser()(address)'), fees.releaser, `${fees.id} fee jar releaser`);
  requireEqual(
    call(rpc, fees.releaser, 'configSetter()(address)'),
    fees.contracts.feeJarThresholdSetter!.address,
    `${fees.id} fee jar setter`,
  );
}

// The TeeRegistry of the bridges accepts the PCR0 that the bridges file lists. Oxide checks its fleet.
function liveTeeRegistry(records: Records, rpc: string): void {
  const { oxide } = records;
  requireEqual(call(rpc, oxide.teeRegistry, 'PCR0_HASH()(bytes32)'), pcr0Hash(oxide.pcr0), 'TeeRegistry PCR0 hash');
}

// Checks 14 and 15: the channel's contracts are the ones its receipt verified.
async function liveChannel(records: Records, rpc: string, node: ReturnType<typeof deploymentAztecNode>): Promise<void> {
  const { executor, broadcaster } = records.channel!;
  requireEqual(cast(rpc, ['codehash', executor.address]), executor.codeHash, 'OperationExecutor code hash');
  // A stablecoin withdrawal subsidy pays only the withdrawals of an executor that runs the OperationExecutor code it
  // was built with.
  for (const { bridge } of records.bridges) {
    if (bridge.stablecoinWithdrawalSubsidy === null) continue;
    requireValue(
      equalHex(
        call(rpc, bridge.stablecoinWithdrawalSubsidy, 'OPERATION_EXECUTOR_CODEHASH()(bytes32)'),
        executor.codeHash,
      ),
      `the stablecoin withdrawal subsidy of bridge ${bridge.id} does not trust the channel's OperationExecutor`,
    );
  }
  const instance = await node.getContract(AztecAddress.fromStringUnsafe(broadcaster.address), 'checkpointed');
  requireValue(
    instance && equalHex(instance.currentContractClassId.toString(), broadcaster.classId),
    'Broadcaster is not visible at the checkpointed tip',
  );
}

// The units whose contracts or entry a deposit resolves through. A funded smoke runs when one of them moves. A new
// row moves name-core, and a new bridge for a listed row moves the forwarding table, so they stand for the bridges.
const smokeRoles = ['accounts', 'nameCore', 'forwardingTable', 'operator'] as const;

// The funded-deposit step of a smoke: `passed` carries the sweep evidence; `skipped` means the step has not been
// exercised yet. Its reason says why: `no-serving-relayer` when no relayer served the Portal, `no-sipa-broadcaster`
// when nothing broadcasts the funded SIPA on L2.
export type DepositStatus = 'passed' | 'skipped';

export function depositStatus(smoke: Json): DepositStatus {
  const deposit = record(smoke.fundedDeposit, 'funded-deposit exercise');
  const status = deposit.status;
  requireValue(status === 'passed' || status === 'skipped', 'funded-deposit status must be passed or skipped');
  return status;
}

// Whether the whole names smoke was skipped: the environment held no key of the accounts' domain owner, so the
// smoke registered no test name, and it has no CCIP proof and no funded deposit either.
export function namesSkipped(smoke: Json): boolean {
  if (smoke.names === undefined) return false;
  const names = record(smoke.names, 'names exercise');
  requireValue(names.status === 'skipped', 'names status must be skipped');
  stringField(names.reason, 'skipped names reason');
  return true;
}

// Whether a serving relayer can let the deposit step pass. It cannot when nothing broadcasts the funded SIPA on L2.
function skippedForRelayer(smoke: Json): boolean {
  return record(smoke.fundedDeposit, 'funded-deposit exercise').reason !== noSipaBroadcasterReason;
}

// The warnings an entry carries for its smoke evidence.
export function smokeWarnings(smoke: Json | undefined): string[] {
  if (!smoke) return [];
  if (namesSkipped(smoke)) return [skippedNamesWarning];
  return depositStatus(smoke) === 'skipped' ? [skippedDepositWarning] : [];
}

// Whether an app entry needs fresh smoke evidence: it has none yet, a deposit-path unit moved since it ran, or its
// deposit step was skipped for want of a relayer and a relayer serves the Portal now. A repeat skip changes nothing
// in the entry, so it publishes no revision; a pass clears the warning and does.
export function smokeRequired(store: Store, records: Records, serving: ServingRelayer | null = null): boolean {
  if (!records.nameCore) return false;
  const current = readCurrent(store, entryUnit, records.request.deploymentId);
  if (!current?.record.smoke) return true;
  const smoke = record(current.record.smoke, 'entry smoke');
  // A relayer cannot help a skipped names smoke; it runs again when a deposit-path unit moves.
  if (depositStatus(smoke) === 'skipped' && serving && !namesSkipped(smoke) && skippedForRelayer(smoke)) return true;
  return smokeRoles.some(role => {
    const ref = records.request[role];
    return !ref || !sameRef(smoke[role] as CatalogRef | undefined, ref);
  });
}

const metadataAbi = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function ownerOf(bytes32 nameHash) view returns (address)',
]);

function l1Receipt(rpc: string, hash: string, to: string): Json {
  const receipt = record(parseJson(cast(rpc, ['receipt', hash, '--json']), 'L1 transaction receipt'), 'L1 receipt');
  requireValue(
    ['0x1', 1, 'success'].includes(receipt.status as string | number) && equalHex(receipt.to, to),
    `transaction ${hash} did not succeed at expected contract`,
  );
  return receipt;
}

// Checks smoke evidence against the entry's units and the chain: the test name, the CCIP proof through the
// operator's gateway and, when the deposit step ran, the L2 broadcast of the sweep and the L1 sweep through this
// entry's channel executor into the fee token's Portal. Whichever relayer swept it is a note in the evidence, not a
// check.
export async function verifySmokeEvidence(records: Records, evidence: Json, rpc: string): Promise<void> {
  const { channel, nameCore, operator, accounts } = records;
  requireValue(nameCore && operator && accounts && channel, 'smoke evidence belongs to an app entry');
  const { bridge, seed } = smokeBridge(records);
  for (const role of smokeRoles)
    requireValue(sameRef(evidence[role] as CatalogRef, records.request[role]!), `smoke evidence is for another ${role} revision`);
  if (namesSkipped(evidence)) {
    requireValue(depositStatus(evidence) === 'skipped', 'a skipped names smoke cannot have funded a deposit');
    return;
  }
  const client = createPublicClient({ transport: http(rpc) });
  const registration = record(evidence.registration, 'smoke registration');
  const name = stringField(registration.name, 'smoke name');
  const nameHash = stringField(registration.nameHash, 'smoke name hash', bytes32);
  requireValue(name.endsWith('.oxide.eth') && namehash(name).toLowerCase() === nameHash.toLowerCase(),
    'smoke name hash differs from the registered name');
  l1Receipt(rpc,
    stringField(registration.sweepTxHash, 'registration sweep transaction', /^0x[a-fA-F0-9]{64}$/),
    stringField(registration.sipa, 'registration SIPA', address));
  const owner = await client.readContract({
    address: accounts.contracts.nameRegistry.toLowerCase() as Address,
    abi: metadataAbi,
    functionName: 'ownerOf',
    args: [nameHash as `0x${string}`],
  });
  requireValue(equalHex(owner, stringField(registration.account, 'registered account', address)),
    'the test name is owned by another account');
  const resolver = nameCore.contracts.resolver;
  const publicUrl = stringField(record(operator.runtime, 'operator runtime').public_url, 'public gateway URL');
  const proof = record(evidence.ccip, 'smoke CCIP proof');
  const url = stringField(proof.url, 'CCIP URL');
  requireValue(url.startsWith(`${publicUrl}/`), "CCIP proof did not use the operator's gateway");
  const extraData = stringField(proof.extraData, 'CCIP extra data', /^0x[a-fA-F0-9]+$/);
  const resolveWithProof = (bytes: string) =>
    call(rpc, resolver, 'resolveWithProof(bytes,bytes)(bytes)', [bytes, extraData]).toLowerCase();
  // The gateway allocates a fresh SIPA on every request, so check the captured answer on-chain.
  requireValue(
    resolveWithProof(stringField(proof.response, 'captured CCIP response', /^0x[a-fA-F0-9]+$/)) ===
      stringField(proof.expectedResult, 'expected CCIP result', /^0x[a-fA-F0-9]+$/).toLowerCase(),
    'on-chain Resolver result differs from the smoke client',
  );
  if (depositStatus(evidence) === 'skipped') {
    stringField(record(evidence.fundedDeposit, 'funded-deposit exercise').reason, 'skipped deposit reason');
    return;
  }
  const deposit = record(evidence.fundedDeposit, 'funded-deposit exercise');
  const amount = BigInt(stringField(deposit.amount, 'funded deposit amount', /^[1-9][0-9]*$/));
  const sipa = stringField(deposit.sipa, 'test SIPA', address);
  const portal = bridge.portal;
  const relayerHash = stringField(deposit.relayerTxHash, 'relayer sweep transaction', /^0x[a-fA-F0-9]{64}$/);
  const sweep = l1Receipt(rpc, relayerHash, channel.executor.address);
  const logs = Array.isArray(sweep.logs) ? sweep.logs.map(value => record(value, 'sweep log')) : [];
  const emitted = (at: string, signature: string) => {
    const topic = keccak256(stringToHex(signature));
    return logs.some(log => equalHex(log.address, at) && Array.isArray(log.topics) && equalHex(log.topics[0], topic));
  };
  requireValue(emitted(portal, 'Deposit(bytes32,uint256,bytes32,uint256)'), 'the sweep emitted no Portal deposit');
  requireValue(emitted(sipa, 'Sweep(uint256,uint256)'), 'the relayer transaction did not sweep the test SIPA');
  requireValue(equalHex(deposit.token, seed.underlyingAddress), 'funded-deposit token differs from Portal underlying');
  const balances = Array.isArray(deposit.balances) ? deposit.balances.map(value => record(value, 'balance')) : [];
  for (const holder of [sipa, portal]) {
    const balance = balances.find(item => equalHex(item.address, holder));
    requireValue(balance, `missing balance evidence for ${holder}`);
    for (const point of ['before', 'after'] as const) {
      const observed = await client.readContract({
        address: seed.underlyingAddress.toLowerCase() as Address,
        abi: metadataAbi,
        functionName: 'balanceOf',
        args: [holder.toLowerCase() as Address],
        blockNumber: BigInt(stringField(balance[`${point}Block`], `${point} block`, /^[0-9]+$/)),
      });
      requireValue(observed === BigInt(String(balance[point])), `token balance ${point} differs from on-chain history`);
    }
    if (equalHex(holder, sipa))
      requireValue(BigInt(String(balance.before)) >= amount && BigInt(String(balance.after)) === 0n, 'test SIPA was not emptied');
    else requireValue(BigInt(String(balance.after)) > BigInt(String(balance.before)), 'Portal balance did not increase');
  }
  const l2Receipt = await l2Node(records.environment).getTxReceipt(
    TxHash.fromString(stringField(deposit.l2TxHash, 'L2 broadcast transaction', /^0x[a-fA-F0-9]{64}$/)),
  );
  requireValue(
    [TxStatus.CHECKPOINTED, TxStatus.PROVEN, TxStatus.FINALIZED].includes(l2Receipt.status as TxStatus) &&
      l2Receipt.executionResult === TxExecutionResult.SUCCESS,
    'the L2 broadcast of the sweep is not a checkpointed, successful L2 transaction',
  );
}

// Checks 16 to 20 against live state: the registry points at name-core, the operator entry is the one recorded,
// and the gateway still serves a proof the Resolver accepts. A smoke whose deposit step was skipped leaves the
// entry with a warning until a later smoke passes it.
async function liveFull(records: Records, rpc: string, smoke: Json | undefined, warnings: string[]): Promise<void> {
  const { accounts, nameCore, operator, forwardingTable } = records;
  const registry = accounts!.contracts.nameRegistry;
  requireEqual(call(rpc, registry, 'resolver()(address)'), nameCore!.contracts.resolver, 'NameRegistry resolver');
  requireEqual(
    call(rpc, registry, 'registrationController()(address)'),
    nameCore!.contracts.registrationController,
    'NameRegistry controller',
  );
  const live = await readOperatorEntry(createPublicClient({ transport: http(rpc) }),
    accounts!.contracts.accountMetadataRegistry.toLowerCase() as Address, operator!.operator.toLowerCase() as Address);
  requireValue(
    live.url === operator!.entry.url &&
      equalHex(live.forwardingTable, operator!.entry.forwardingTable) &&
      equalHex(live.l2Address, operator!.entry.l2Address) &&
      live.publicKey.x === operator!.entry.publicKey.x &&
      live.publicKey.y === operator!.entry.publicKey.y,
    'the live operator entry differs from the operator receipt',
  );
  // The table still routes each row that name-core wrote to its Portal, with the fees of name-core's factories.
  const missing = await planRowWrites(
    createPublicClient({ transport: http(rpc) }),
    forwardingTable!.table as Address,
    nameCoreTableRows(nameCore!),
  );
  requireValue(missing.length === 0, `forwarding-table rows ${missing.map(write => write.key).join(', ')} moved on chain`);
  await liveSmoke(records, rpc, smoke, warnings);
}

async function liveSmoke(records: Records, rpc: string, smoke: Json | undefined, warnings: string[]): Promise<void> {
  const { nameCore } = records;
  if (!smoke) return;
  warnings.push(...smokeWarnings(smoke));
  // A skipped names smoke has no CCIP request to send again.
  if (namesSkipped(smoke)) return;
  const ccip = record(smoke.ccip, 'smoke CCIP request');
  const response = await fetch(stringField(ccip.url, 'CCIP URL'), { signal: AbortSignal.timeout(30_000) });
  requireValue(response.ok, `resolver gateway returned HTTP ${response.status}`);
  const proof = stringField(record(await response.json(), 'gateway response').data, 'gateway proof', /^0x[a-fA-F0-9]+$/);
  const resolved = call(rpc, nameCore!.contracts.resolver, 'resolveWithProof(bytes,bytes)(bytes)', [
    proof,
    stringField(ccip.extraData, 'CCIP extra data', /^0x[a-fA-F0-9]+$/),
  ]);
  requireValue(/^0x0{24}[a-fA-F0-9]{40}$/.test(resolved), 'the Resolver rejected the gateway proof');
}

// The gateway check replays the newest smoke's CCIP request; before a required smoke runs there is none to replay.
export async function liveChecks(records: Records, store: Store, smoke?: Json, needsSmoke = false): Promise<LiveState> {
  const playground = playgroundPeriphery(records.environment);
  const rpc = playground ? l1Rpc(records.environment) : stringField(process.env.ETH_RPC_URL, 'ETH_RPC_URL');
  const node = l2Node(records.environment);
  const warnings: string[] = [];
  for (const item of records.bridges) await liveBridge(records, item, rpc, warnings);
  if (playground) {
    requireEqual(cast(rpc, ['codehash', records.chain.registryAddress]), records.chain.registryCodeHash, 'Registry code hash');
    await requirePlaygroundNodeL2(records.environment, records.bridges[0]!.bridge, node);
  }
  liveFeatures(records, rpc);
  liveFees(records, rpc);
  liveTeeRegistry(records, rpc);
  if (records.channel) await liveChannel(records, rpc, node);
  if (records.nameCore) {
    const stored = readCurrent(store, entryUnit, records.request.deploymentId)?.record.smoke as Json | undefined;
    const evidence = smoke ?? (needsSmoke ? undefined : stored);
    if (smoke) await verifySmokeEvidence(records, smoke, rpc);
    await liveFull(records, rpc, evidence, warnings);
  }
  return { warnings };
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

export function entryPlanSha256(entry: Entry): string {
  const { gitSha: _gitSha, deployedAt: _deployedAt, updatedAt: _updatedAt, ...facts } = entry;
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

const refFlags = {
  '--bridges': 'bridges',
  '--channel': 'channel',
  '--accounts': 'accounts',
  '--name-core': 'nameCore',
  '--forwarding-table': 'forwardingTable',
  '--operator': 'operator',
  '--fees': 'fees',
  '--features': 'features',
} as const;

const composeUsage =
  'usage: compose_deployment plan|publish DEPLOYMENT_ID oxide-app OUT_DIR BUCKET --bridges BRIDGE_REFS_JSON ' +
  '--channel CHANNEL_REF --accounts ACCOUNTS_REF --name-core NAME_CORE_REF ' +
  '--forwarding-table FORWARDING_TABLE_REF --operator OPERATOR_REF ' +
  '[--fees FEES_REF] [--features FEATURE_REFS_JSON] [--smoke SMOKE_EVIDENCE_JSON | --run-smoke SMOKE_OUT_DIR]\n' +
  '   or: compose_deployment candidate dep-plyg-NAME oxide-app OUT_DIR CATALOG_BUCKET with the same unit refs ' +
  'except --operator; provide --probe-name REGISTERED_NAME and --fees FEES_REF';

const composeOperations = { s3Store, cleanCommit, liveChecks, run, verifySmokeEvidence, liveSmoke };

async function composeCandidate(
  context: PlaygroundContext,
  directory: string,
  bucket: string,
  deploymentId: string,
  type: string,
  refs: ComposeRefs,
  probeName: string,
) {
  const environment = context.destination.scope;
  requireValue(deploymentId === `dep-${environment}` && type === 'oxide-app' && refs.fees && refs.bridges,
    'candidate requires this playground’s deployment ID, app type, bridge refs and fees ref');
  stringField(probeName, 'registered resolver probe name', /^[a-z0-9][a-z0-9-]{0,62}\.oxide\.eth$/);
  const checkout = cleanCommit();
  const origins = playgroundPublicationOrigins(context);
  requireValue(bucket === origins.catalogBucket, 'candidate records must come from the playground catalog');
  const store = s3Store(bucket, environment);
  const unit = (kind: 'accounts' | 'nameCore' | 'forwardingTable' | 'channel') =>
    parseRevisionRef(refs[kind], environment, kind).ref;
  const units = resolveOperator(store, unit('accounts'), unit('nameCore'), unit('forwardingTable'), unit('channel'));
  const verified = await verifyPlaygroundResolver(context, units, origins.imageRepository, probeName);
  requireValue(verified.runtime.source_commit === checkout,
    'resolver image source differs from the checked-out periphery release');
  const operatorId = `rop-${environment}`;
  const operatorDirectory = unitDirectory('operator', operatorId);
  const operator = buildRecord(operatorUnit, environment, operatorId, {
    stage: 'deployed',
    requires: units.requires,
    operator: verified.runtime.operator_address,
    entry: verified.entry,
    runtime: verified.runtime,
  }, null);
  const operatorRef = catalogBytesRef(catalogPath(environment, operatorDirectory),
    Buffer.from(`${JSON.stringify(operator, null, 2)}\n`), digest => `${digest}.json`);
  const request = parseRequest(deploymentId, type, { ...refs, operator: operatorRef }, environment);
  const records = resolveRecords(request, store, { candidateOperator: parseRecord(operatorUnit, operator, environment) });
  const live = await liveChecks(records, store, undefined, true);
  requireValue(!live.warnings.some(warning => warning.startsWith('portal-frozen')),
    'a candidate cannot publish a frozen Portal');
  const client = createPublicClient({ transport: http(l1Rpc(environment)) });
  const releaseAt = await playgroundReleaseTimestamp(records.channel!.executor.deployment,
    blockNumber => client.getBlock({ blockNumber }));
  const entry = buildEntry(records, live, { gitSha: checkout, deployedAt: releaseAt, updatedAt: releaseAt });
  requireValue(isApp(entry), 'expected a composed playground app');
  const file = environmentBridgesFile(environment);
  const upstream = (file.value.deployments as Json[]).find(item => item.deploymentId === context.source.deploymentId)!;
  const source = {
    profile: context.source.profile,
    url: file.url,
    deploymentId: context.source.deploymentId,
    sha256: file.sha256,
    ...(upstream.gitSha === undefined ? {} : { gitSha: stringField(upstream.gitSha, 'upstream bridge commit', /^[a-fA-F0-9]{40}$/) }),
  };
  const composed = buildRecord(entryUnit, environment, deploymentId, {
    stage: 'composed', requires: entryRequires(records), entry, source,
  }, null);
  requireValue(JSON.stringify(verified.runtime) === JSON.stringify(playgroundResolverRuntime(context)) &&
    JSON.stringify(verified.serving) === JSON.stringify(readServingResolver(verified.runtime, origins.imageRepository)),
    'resolver runtime or task changed after composition');
  const result = await publishPlaygroundCandidate(context, origins, entry, { directory: operatorDirectory, value: operator },
    { directory: unitDirectory('entry', deploymentId), value: composed }, {
      checkout, verifiedAt: new Date().toISOString(), source, request, resolver: verified,
    });
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeJson(path.join(directory, 'candidate.json'), result);
  writeJson(path.join(directory, 'wallet-input.json'), result.candidate.wallet);
  console.log(JSON.stringify(result.candidateRef, null, 2));
}

export async function composeDeployment(args: string[], operations = composeOperations): Promise<void> {
  const [mode, deploymentId, type, directory, bucket, ...flags] = args;
  requireValue((mode === 'plan' || mode === 'publish' || mode === 'candidate') && deploymentId && type && directory && bucket, composeUsage);
  let probeName: string | undefined;
  const files: Partial<Record<(typeof refFlags)[keyof typeof refFlags] | 'smoke' | 'run-smoke', string>> = {};
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index]!;
    const file = flags[index + 1];
    if (flag === '--probe-name') {
      requireValue(mode === 'candidate' && file && !probeName, composeUsage);
      probeName = file;
      continue;
    }
    const name =
      flag === '--smoke' || flag === '--run-smoke'
        ? (flag.slice(2) as 'smoke' | 'run-smoke')
        : refFlags[flag as keyof typeof refFlags];
    requireValue(name && file && !(name in files), composeUsage);
    files[name] = file;
  }
  requireValue(!(files.smoke && files['run-smoke']), 'give either --smoke or --run-smoke');
  const smokeFile = files.smoke;
  const smokeDirectory = files['run-smoke'];
  const read = (file: string | undefined) => (file === undefined ? undefined : parseJson(readFileSync(file), file));
  const environment = deployEnvironment().name;
  const playground = playgroundPeriphery(environment);
  const refs = {
    bridges: files.bridges === undefined ? undefined : record(read(files.bridges), 'bridge references'),
    channel: read(files.channel),
    accounts: read(files.accounts),
    nameCore: read(files.nameCore),
    forwardingTable: read(files.forwardingTable),
    operator: read(files.operator),
    fees: read(files.fees),
    features: files.features === undefined ? undefined : record(read(files.features), 'feature references'),
  };
  if (mode === 'candidate') {
    requireValue(playground && probeName && !files.operator && !smokeFile && !smokeDirectory, composeUsage);
    return composeCandidate(playground, directory, bucket, deploymentId, type, refs, probeName);
  }
  requireValue(mode !== 'publish' || !playground, 'playgrounds compose immutable candidates, not active entries');
  const request = parseRequest(deploymentId, type, refs, environment);
  const gitSha = mode === 'publish' ? operations.cleanCommit() : output('git', ['rev-parse', 'HEAD']);
  const store = operations.s3Store(bucket, environment);
  const records = resolveRecords(request, store);
  const served = smokeBridge(records);
  const serving = await servingRelayer(store, {
    deploymentId,
    portal: served.bridge.portal,
    rollupVersion: served.bridge.rollupVersion,
    token: served.seed.underlyingAddress,
  });
  const needsSmoke = smokeRequired(store, records, serving);
  let smoke = smokeFile ? record(parseJson(readFileSync(smokeFile), smokeFile), 'smoke evidence') : undefined;
  requireValue(
    mode === 'plan' || !needsSmoke || smoke || smokeDirectory,
    'the entry needs fresh smoke evidence; give --run-smoke or pass evidence with --smoke',
  );
  const live = await operations.liveChecks(records, store, smoke, needsSmoke);
  if (needsSmoke && !smoke && smokeDirectory) {
    operations.run(
      'bash',
      [
        path.join(root, 'bash/composer/run_smoke.sh'),
        bucket,
        environment,
        files.accounts!,
        files.nameCore!,
        files.forwardingTable!,
        files.operator!,
        smokeDirectory,
      ],
      { inherit: true },
    );
    const evidenceFile = path.join(smokeDirectory, 'smoke-evidence.json');
    smoke = record(parseJson(readFileSync(evidenceFile), evidenceFile), 'smoke evidence');
    const rpc = playgroundPeriphery(environment) ? l1Rpc(environment) : stringField(process.env.ETH_RPC_URL, 'ETH_RPC_URL');
    await operations.verifySmokeEvidence(records, smoke, rpc);
    await operations.liveSmoke(records, rpc, smoke, live.warnings);
  }
  const now = new Date().toISOString();
  const entry = buildEntry(records, live, { gitSha, deployedAt: now, updatedAt: now });
  const plan = planEntry(store, records, entry, smoke);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeJson(path.join(directory, 'serving-relayer.json'), serving);
  writeFileSync(path.join(directory, 'smoke-required'), `${needsSmoke && !smoke}\n`, { mode: 0o600 });
  writeJson(path.join(directory, 'request.json'), request);
  const planSha256 = entryPlanSha256(entry);
  writeFileSync(path.join(directory, 'entry-plan.sha256'), `${planSha256}\n`, { mode: 0o600 });
  if (mode === 'publish' && process.env.EXPECTED_ENTRY_PLAN_SHA256) {
    requireValue(
      planSha256 === process.env.EXPECTED_ENTRY_PLAN_SHA256,
      'entry facts changed after the composition plan; review the new plan before publishing',
    );
  }
  if (!plan.changed) {
    writeJson(path.join(directory, 'entry.json'), plan.current!.record.entry);
    if (mode === 'publish') writeJson(path.join(directory, 'entry-ref.json'), plan.current!.ref);
    console.log(`Deployment ${deploymentId} is unchanged; nothing to publish`);
    return;
  }
  if (mode === 'plan') {
    writeJson(
      path.join(directory, 'entry.json'),
      plan.current ? { ...entry, deployedAt: plan.current.record.entry.deployedAt } : entry,
    );
    console.log(
      `Deployment ${deploymentId} would publish a ${plan.current ? 'new revision' : 'first entry'}` +
        ` (${entry.deploymentType}, warnings: ${entry.warnings.join(', ') || 'none'})`,
    );
    if (plan.current) {
      const deleted = deletedEntryValues(plan.current.record.entry, entry);
      console.log(
        Object.keys(deleted).length
          ? `The revision overwrites or removes these values:\n${JSON.stringify(deleted, null, 2)}`
          : 'The revision only adds values',
      );
    }
    return;
  }
  // The composer is the only writer of these paths; the pointer write fails if another run moved it meanwhile.
  const { ref, record: published } = publishEntry(store, plan);
  writeJson(path.join(directory, 'entry.json'), published.entry);
  writeJson(path.join(directory, 'entry-ref.json'), ref);
  console.log(JSON.stringify(ref, null, 2));
}
