import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type Address, createPublicClient, http, parseAbi } from 'viem';

import { type BridgeGadgets, readBridgeGadgets } from '../bridge/bridge_gadgets_seed.js';
import { type BridgeReceipt, readBridge } from '../bridge/bridge_receipt.js';
import type { bridgeInputs } from '../bridge/prepare_bridge_inputs.js';
import { type ChannelReceipt, channelUnit } from '../channel/channel_record.js';
import { type FeaturePins } from '../feature/feature_pins.js';
import { pinVariable } from '../feature/feature_seed.js';
import {
  type ForwardingTableReceipt,
  type forwardingTableInputs,
  readForwardingTable,
} from '../forwarding_table/forwarding_table.js';
import {
  address,
  bytes32,
  contractPins,
  environmentsDirectory,
  hex64,
  parseJson,
  record,
  repoRoot,
  requireValue,
  stringField,
} from '../lib/commands.js';
import { environmentChain, environmentName, requireSameL2 } from '../lib/environment.js';
import { type CatalogRef, sha256 } from '../lib/s3_catalog_store.js';
import { seedName } from '../lib/seed_name.js';
import { etherplanMixer, parseUnitId } from '../lib/unit_id.js';
import {
  type Requires,
  type Store,
  type UnitRecord,
  type UnitSpec,
  dependency,
  parseRevisionRef,
  publishRevision,
  readCurrent,
  readRecord,
  readRequired,
  requireDependency,
  s3Store,
  sameIdentity,
  sameRef,
  unchangedRevision,
} from '../lib/unit_record.js';
import { type UnitResult, unitResource } from '../lib/unit_result.js';
import { type AccountsReceipt, type accountsInputs, accountsUnit, readAccounts } from './accounts.js';
import { liveCall, liveCodeHash, replacedContracts, zeroAddress } from './common.js';
import { bridgeRole, resolveRowBridges, rowKeys } from './row_bridges.js';
import {
  type SipaFactories,
  type SipaType,
  sipaFactoryContracts,
  sipaImplementationContracts,
  sipaTypes,
} from './sipa_factories.js';
import {
  type SweepFees,
  type TableRow,
  feeTokenRow,
  listedFactories,
  parseSweepFees,
  parseTableRows,
  planRowWrites,
  rowTypeFees,
  sweepFeeRows,
} from './table_rows.js';

type Json = Record<string, unknown>;
const decimal = /^(0|[1-9][0-9]*)$/;

// The name-core seed: the registration fee token and the registration terms, which the controller takes as
// constructor inputs, the sweep gas ceiling of each SIPA type, which name-core sets on every deposit subsidy, and the
// sweep fees of each SIPA type by row, which name-core writes on the forwarding table for its factories, and the config
// of each row's deposit subsidy. The rows of the sweep fees are the rows of the app, and the deposit configs list each
// of them. `droppedRegistrationFactories` lists the registration factories that leave the controller's whitelist; drop
// one only after none of its SIPAs is pending.
export type NameCoreSeed = {
  feeTokenAddress: string;
  feeTokenCodeHash: string;
  registrationMin: string;
  registrationFee: string;
  sweepGasCeilings: SweepGasCeilings;
  sweepFees: SweepFees;
  depositConfigs: DepositConfigs;
  droppedRegistrationFactories: string[];
};

// The config that name-core sets on a row's deposit subsidy: the relayer profit that it targets, the most that it pays
// for one operation, and the smallest amount that a deposit credits. A maxSubsidyPerOperation of "0" pays nothing.
export type DepositConfig = { targetRelayerProfit: string; maxSubsidyPerOperation: string; minCreditedAmount: string };
export type DepositConfigs = Record<string, DepositConfig>;

// The sweep gas ceilings, by SIPA type.
export type SweepGasCeilings = Partial<Record<SipaType, string>>;

const seedFields = [
  'feeTokenAddress',
  'feeTokenCodeHash',
  'registrationMin',
  'registrationFee',
  'sweepGasCeilings',
  'sweepFees',
  'depositConfigs',
  'droppedRegistrationFactories',
];
const optionalSeedFields = ['droppedRegistrationFactories'];
const depositConfigFields = ['targetRelayerProfit', 'maxSubsidyPerOperation', 'minCreditedAmount'] as const;

function positive(value: unknown, name: string): string {
  const text = stringField(value, name, decimal);
  requireValue(BigInt(text) > 0n, `${name} must be positive`);
  return text;
}

// A ceiling of 0 stops the subsidy of a SIPA type. Deposits and registrations must keep a subsidy.
const subsidizedTypes: readonly SipaType[] = ['deposit', 'registration'];

// Every deposit subsidy lists each SIPA factory, so a checked-in seed sets the ceiling of each SIPA type. A revision
// recorded earlier may lack one.
function parseSweepGasCeilings(value: unknown, recorded: boolean): SweepGasCeilings {
  const ceilings = record(value, 'sweep gas ceilings');
  requireValue(Object.keys(ceilings).length > 0, 'sweep gas ceilings must list a SIPA type');
  for (const name of Object.keys(ceilings))
    requireValue((sipaTypes as string[]).includes(name), `sweep gas ceilings list an unknown SIPA type: ${name}`);
  if (!recorded)
    for (const type of sipaTypes) requireValue(type in ceilings, `sweep gas ceilings must list ${type}`);
  return Object.fromEntries(
    sipaTypes
      .filter(type => type in ceilings)
      .map(type => {
        const field = `${type} sweep gas ceiling`;
        return [
          type,
          subsidizedTypes.includes(type) ? positive(ceilings[type], field) : stringField(ceilings[type], field, decimal),
        ];
      }),
  );
}

function addressList(value: unknown, name: string): string[] {
  if (value === undefined) return [];
  requireValue(Array.isArray(value), `${name} must be a list of addresses`);
  const list = value.map((item, index) => stringField(item, `${name}[${index}]`, address).toLowerCase());
  requireValue(new Set(list).size === list.length, `${name} lists an address twice`);
  requireValue(!list.includes(zeroAddress), `${name} lists the zero address`);
  return list;
}

// A deposit config for each row of the sweep fees. Each value is a uint128 of the DepositSubsidy.
function parseDepositConfigs(value: unknown, sweepFees: SweepFees): DepositConfigs {
  const configs = record(value, 'deposit configs');
  const rows = Object.keys(configs).sort();
  requireValue(
    JSON.stringify(rows) === JSON.stringify(sweepFeeRows(sweepFees)),
    `the deposit configs list rows (${rows.join(', ')}) other than the rows of the sweep fees ` +
      `(${sweepFeeRows(sweepFees).join(', ')})`,
  );
  return Object.fromEntries(
    Object.entries(configs).map(([key, value]) => {
      const config = record(value, `row ${key} deposit config`);
      requireValue(
        Object.keys(config).length === depositConfigFields.length &&
          depositConfigFields.every(field => field in config),
        `row ${key} deposit config must contain only ${depositConfigFields.join(', ')}`,
      );
      const fields = depositConfigFields.map(field => {
        const text = stringField(config[field], `row ${key} ${field}`, decimal);
        requireValue(BigInt(text) < 2n ** 128n, `row ${key} ${field} must fit uint128`);
        return [field, text];
      });
      return [key, Object.fromEntries(fields) as DepositConfig];
    }),
  );
}

// A revision recorded before the seed held the sweep gas ceilings, the sweep fees or the deposit configs has none; a
// checked-in seed must hold them.
const recordedOptionalFields = ['sweepGasCeilings', 'sweepFees', 'depositConfigs'];

export function parseNameCoreSeedDocument(value: unknown, { recorded = false, local = false } = {}): NameCoreSeed {
  const document = record(value, 'name-core seed');
  requireValue(
    Object.keys(document).length === 1 && 'deployment' in document,
    'name-core seed must contain only deployment',
  );
  const d = record(document.deployment, 'name-core seed deployment');
  const required = seedFields.filter(
    key => !optionalSeedFields.includes(key) && !(recorded && recordedOptionalFields.includes(key) && !(key in d)),
  );
  requireValue(
    Object.keys(d).every(key => seedFields.includes(key)) && required.every(key => key in d),
    'name-core seed deployment has missing or unexpected fields',
  );
  const sweepFees = 'sweepFees' in d ? parseSweepFees(d.sweepFees) : {};
  const seed: NameCoreSeed = {
    feeTokenAddress: stringField(d.feeTokenAddress, 'fee token', address).toLowerCase(),
    feeTokenCodeHash: stringField(d.feeTokenCodeHash, 'fee token code hash', bytes32).toLowerCase(),
    registrationMin: positive(d.registrationMin, 'registration minimum'),
    registrationFee: positive(d.registrationFee, 'registration fee'),
    sweepGasCeilings: 'sweepGasCeilings' in d ? parseSweepGasCeilings(d.sweepGasCeilings, recorded) : {},
    sweepFees,
    depositConfigs: 'depositConfigs' in d ? parseDepositConfigs(d.depositConfigs, sweepFees) : {},
    droppedRegistrationFactories: addressList(d.droppedRegistrationFactories, 'dropped registration factories'),
  };
  // A registration deposits its minimum less the registration fee into the Portal, so that amount must be positive.
  // A local seed only needs positive terms: the controller takes any deposit of at least registrationMin plus
  // registrationFee, so a local run can use the account service's schedules.
  requireValue(
    local || BigInt(seed.registrationMin) > BigInt(seed.registrationFee),
    'registration minimum does not deposit an amount into the Portal after fees',
  );
  return seed;
}

export function readNameCoreSeed(environment: string, id: string): { seed: NameCoreSeed; sha256: string } {
  stringField(environment, 'environment', environmentName);
  parseUnitId('nameCore', id);
  const seeds = path.join(environmentsDirectory(), 'deployments/seeds', environment);
  const file = path.join(seeds, 'name-cores', `${seedName(environment, id)}.json`);
  requireValue(existsSync(file), `missing checked-in name-core seed: ${file}`);
  const bytes = readFileSync(file);
  return {
    seed: parseNameCoreSeedDocument(parseJson(bytes, 'name-core seed'), { local: environment === 'local' }),
    sha256: sha256(bytes),
  };
}

export function resolverPins(): { circuitSha256: string; vkSha256: string; verifierSha256: string } {
  const digest = (file: string) => sha256(readFileSync(file));
  // The pin's SHA-256 of each file is the SHA-256 of Oxide's pinned resolver circuit and vk.
  const pin = record(record(parseJson(readFileSync(contractPins), 'contract pins'), 'contract pins').resolver_circuit, 'resolver circuit pin');
  const pins = record(pin.artifacts, 'resolver circuit artifacts');
  const pinned = (file: string) => stringField(record(pins[file], file).sha256, `${file} SHA-256`, hex64);
  return {
    circuitSha256: pinned('resolver_circuit.json'),
    vkSha256: pinned('vk'),
    verifierSha256: digest(path.join(repoRoot, 'packages/l1-contracts/solidity/src/pinned/PinnedResolverVerifier.sol')),
  };
}

export type NameCoreContracts = {
  // The SIPA factory of each type, and the implementation that each created.
  depositSIPAFactory?: string;
  registrationSIPAFactory?: string;
  addPasskeySIPAFactory?: string;
  depositSIPA?: string;
  registrationSIPA?: string;
  addPasskeySIPA?: string;
  namePortal: string;
  registrationController: string;
  entryPoint: string;
  resolver: string;
  resolverVerifier: string;
  resolverTranscript: string;
};

// The SIPA contracts. A new one replaces the one before it, which stays on chain, so its SIPAs still sweep.
const sipaContracts = [
  ...sipaTypes.map(type => sipaFactoryContracts[type]),
  ...sipaTypes.map(type => sipaImplementationContracts[type]),
] as const;

export type NameCoreBody = Json & {
  owner: string;
  // The deposit subsidy of each row whose bridge enables subsidies. Each pays only the sweeps that the channel's
  // OperationExecutor relays.
  depositSubsidies: Record<string, string>;
  // The registration factories that the controller allows: its whitelist. A revision that the earlier name-core code
  // recorded has none.
  registrationFactories?: string[];
  // The row of each token that name-core wrote on its forwarding table, with name-core's SIPA factories. A revision
  // that the earlier name-core code recorded has none.
  tableRows?: Record<string, TableRow>;
  contracts: NameCoreContracts;
  calls: Json;
};

export type NameCoreReceipt = UnitRecord<NameCoreBody>;

// The contracts a revision records. A run reads only the SIPA contracts of its previous revision, so they are optional.
function parseContracts(value: unknown): NameCoreContracts {
  const c = record(value, 'name-core contracts');
  const at = (name: keyof NameCoreContracts) => stringField(c[name], `name-core ${name}`, address).toLowerCase();
  return {
    ...Object.fromEntries(sipaContracts.filter(name => c[name] !== undefined).map(name => [name, at(name)])),
    namePortal: at('namePortal'),
    registrationController: at('registrationController'),
    entryPoint: at('entryPoint'),
    resolver: at('resolver'),
    resolverVerifier: at('resolverVerifier'),
    resolverTranscript: at('resolverTranscript'),
  };
}

function optionalList(value: unknown, name: string): string[] | undefined {
  return value === undefined ? undefined : addressList(value, name);
}

// The replaceable name contracts and the SIPA factories. They are bound to their accounts: every contract here points
// at that NameRegistry. Name-core holds the deposit subsidy of each row, so it binds the bridge of each row, and the
// subsidies take the channel's OperationExecutor as a constructor input, so it binds a channel on the bridges' L2: a
// new channel is a new set of subsidies. Each SIPA factory pins the forwarding table, so name-core follows the table,
// and writes a row on it for each token, with the fees of its own factories. The table address is fixed for the
// table's ID, so any revision of that table serves. A move to another table is a new set of factories.
export const nameCoreUnit: UnitSpec<NameCoreBody> = {
  kind: 'nameCore',
  stages: ['deployed'],
  anchoredBy: ['accounts'],
  // The key is the earlier field's, whose value was the owner, so an earlier ID keeps its anchor.
  fixed: body => ({ initialBeneficiary: body.owner }),
  facts: ({ sourceCommit: _commit, plans: _plans, observed: _observed, rowTxHashes: _txs, ...facts }) => facts,
  parseBody: (r, { requires }) => {
    requireDependency(requires, 'accounts', 'accounts', 'identity');
    for (const key of rowKeys(requires)) requireDependency(requires, bridgeRole(key), 'bridge', 'identity');
    if (requires.channel) requireDependency(requires, 'channel', 'channel', 'identity');
    // A revision that the earlier name-core code recorded links its table with an exact pin.
    requireValue(
      requires.forwardingTable === undefined || requires.forwardingTable.kind === 'forwardingTable',
      'requires.forwardingTable must be a dependency on a forwarding table',
    );
    const subsidies = record(r.depositSubsidies ?? {}, 'deposit subsidies');
    return {
      ...r,
      owner: stringField(r.owner, 'name-core owner', address),
      depositSubsidies: Object.fromEntries(
        Object.entries(subsidies).map(([key, at]) => [
          key,
          stringField(at, `row ${key} deposit subsidy`, address).toLowerCase(),
        ]),
      ),
      registrationFactories: optionalList(r.registrationFactories, 'registration factories'),
      tableRows: r.tableRows === undefined ? undefined : parseTableRows(r.tableRows, 'forwarding-table rows'),
      contracts: parseContracts(r.contracts),
      calls: record(r.calls, 'recorded calls'),
    };
  },
};

export function readNameCore(store: Store, ref: unknown): NameCoreReceipt {
  return readRecord(store, nameCoreUnit, ref);
}

// The SIPA factory of each type that a name-core revision deployed. It must record each factory and implementation.
export function nameCoreSipaFactories(nameCore: NameCoreReceipt): SipaFactories {
  const c = nameCore.contracts;
  requireValue(
    sipaContracts.every(name => c[name] !== undefined),
    `name-core ${nameCore.id} records no SIPA factory and implementation of each type; deploy a new name-core revision`,
  );
  return Object.fromEntries(sipaTypes.map(type => [type, c[sipaFactoryContracts[type]]!])) as SipaFactories;
}

// The rows that a name-core revision wrote on its forwarding table. It must record them.
export function nameCoreTableRows(nameCore: NameCoreReceipt): Record<string, TableRow> {
  requireValue(
    nameCore.tableRows !== undefined && nameCore.requires.forwardingTable !== undefined,
    `name-core ${nameCore.id} records no forwarding-table rows; deploy a new name-core revision`,
  );
  return nameCore.tableRows;
}

// The bridge of each row of a name-core revision. The bridge must still have the identity it recorded.
export function nameCoreBridges(store: Store, nameCore: NameCoreReceipt): Record<string, BridgeReceipt> {
  return Object.fromEntries(
    rowKeys(nameCore.requires).map(key => {
      const upstream = nameCore.requires[bridgeRole(key)]!;
      const bridge = readBridge(store, upstream.ref);
      requireValue(
        sameIdentity(bridge, upstream),
        `requires.${bridgeRole(key)} recorded another identity than ${bridge.id} has`,
      );
      return [key, bridge];
    }),
  );
}

function cast(rpc: string, at: string, signature: string, args: string[] = []): string {
  return liveCall(rpc, at, signature, args);
}

// The seed's rows are the rows of the app. Registrations settle in the fee token, so its row lists registration
// fees, and the registration fee pays their sweep tip. Any row can charge a beneficiary fee: the table pays the jar of
// the run's fees, which takes every token.
export function requireSeedRows(seed: NameCoreSeed, rows: Record<string, { token: string }>): void {
  const keys = Object.keys(rows).sort();
  requireValue(
    JSON.stringify(sweepFeeRows(seed.sweepFees)) === JSON.stringify(keys),
    `the name-core seed rows (${sweepFeeRows(seed.sweepFees).join(', ')}) differ from the bridges of the run (${keys.join(', ')})`,
  );
  const feeKey = feeTokenRow(rows, seed.feeTokenAddress);
  const registration = seed.sweepFees.registration?.[feeKey];
  requireValue(registration, `row ${feeKey} has the fee token, so the seed must list its registration fees`);
  requireValue(
    BigInt(seed.registrationFee) >= BigInt(registration.sweepTip),
    `registration fee is below the registration sweep tip of row ${feeKey}`,
  );
}

// The rows that a run writes on the table: the bridge, token and Portal of each row, and name-core's factory of each
// SIPA type that the seed lists for the row, with the seed's fees.
export function targetTableRows(
  rows: Record<string, { bridge: string; token: string; portal: string }>,
  sweepFees: SweepFees,
  sipaFactories: SipaFactories,
): Record<string, TableRow> {
  return Object.fromEntries(
    Object.keys(rows)
      .sort()
      .map(key => {
        const { bridge, token, portal } = rows[key]!;
        return [key, { bridge, token, portal, factories: listedFactories(rowTypeFees(sweepFees, key), sipaFactories) }];
      }),
  );
}

export type RegistrationFactoriesPlan = {
  // The registration factories that the controller allows after the run. The owner allows each of them.
  whitelist: string[];
  // The factories that the owner removes from the whitelist.
  dropped: string[];
};

// A registration SIPA calls the controller that the NameRegistry points at when it sweeps, and the controller accepts
// the SIPAs of the factories on its whitelist. The whitelist is the previous one, plus the current registration
// factory, minus the seed's dropped factories, so a new factory does not strand a pending registration of an earlier
// one. The controller does not take a factory, so a new registration factory keeps the controller.
export function planRegistrationFactories(args: {
  previous: string[] | undefined;
  registrationFactory: string;
  droppedFactories: string[];
}): RegistrationFactoriesPlan {
  const registrationFactory = args.registrationFactory.toLowerCase();
  const dropped = [...new Set(args.droppedFactories.map(factory => factory.toLowerCase()))].sort();
  requireValue(
    !dropped.includes(registrationFactory),
    `the seed drops the current registration factory ${registrationFactory} from the whitelist`,
  );
  const whitelist = [...new Set([...(args.previous ?? []), registrationFactory].map(factory => factory.toLowerCase()))]
    .filter(factory => !dropped.includes(factory))
    .sort();
  return { whitelist, dropped };
}

// The registrationFactories variable of the name-core module: a chain of whitelist calls that starts with the module's
// own registration factory, key `current`, then allows each earlier factory and drops each dropped one. The module
// gives the current factory's address itself, so a plan whose factory is not pinned yet still has the chain.
export function registrationFactoryChain(
  plan: RegistrationFactoriesPlan,
  registrationFactory: string | undefined,
): { registrationFactories: Json; lastRegistrationFactory: string } {
  const current = registrationFactory?.toLowerCase();
  const entries = [
    ...plan.whitelist.filter(factory => factory !== current).map(factory => ({ factory, allowed: true })),
    ...plan.dropped.map(factory => ({ factory, allowed: false })),
  ];
  const chain: Json = { current: { factory: null, allowed: true, previous: null } };
  let previous = 'current';
  for (const entry of entries) {
    const key = `f${entry.factory.slice(2, 13)}`;
    requireValue(!(key in chain), `registration factories ${entry.factory} and another share the key ${key}`);
    chain[key] = { ...entry, previous };
    previous = key;
  }
  return { registrationFactories: chain, lastRegistrationFactory: previous };
}

// What a first revision of a name-core ID takes over: the registry values it repoints from, and the whitelist of the
// name-core it replaces, so that the new controller still allows the factories of the pending registrations.
export type Handover = { calls: Json; registrationFactories?: string[] };

// The handover from the controller and resolver the NameRegistry points at now. A new name-core ID on existing
// accounts takes over the NameRegistry from the name-core it points at now. That name-core must be on the same
// accounts and its receipt must record those contracts, or adopted accounts must name them as the earlier pipeline's;
// any other value changed outside the deployer.
export function handoverFrom(
  store: Store,
  accounts: Pick<AccountsReceipt, 'id' | 'kind' | 'anchorSha256' | 'adopted'>,
  controller: string,
  resolver: string,
): Handover {
  const zero = `0x${'0'.repeat(40)}`;
  if (controller === zero && resolver === zero) return { calls: {} };
  const calls = { setRegistrationController: controller, setResolver: resolver };
  const legacy = accounts.adopted?.legacyNameCore;
  if (legacy?.registrationController === controller && legacy.resolver === resolver) {
    console.error(`Taking over the NameRegistry from the earlier pipeline that ${accounts.id} adopted`);
    return { calls };
  }
  const ids = [
    ...new Set(
      store
        .list('deployments/name-core/')
        .map(key => /^deployments\/name-core\/([^/]+)\/current\.json$/.exec(key)?.[1])
        .filter((id): id is string => id !== undefined),
    ),
  ];
  const owner = ids
    .map(id => readCurrent(store, nameCoreUnit, id)?.record)
    .find(
      record =>
        record !== undefined &&
        sameIdentity(record.requires.accounts, accounts) &&
        record.contracts.registrationController.toLowerCase() === controller &&
        record.contracts.resolver.toLowerCase() === resolver,
    );
  requireValue(
    owner,
    `the NameRegistry points at controller ${controller} and resolver ${resolver}, which no name-core of ` +
      `${accounts.id} recorded; it changed outside the deployer`,
  );
  console.error(`Taking over the NameRegistry from ${owner.id}`);
  return { calls, registrationFactories: owner.registrationFactories };
}

// The config that name-core sets on the deposit subsidy of row `key`, from the name-core seed.
function depositConfig(seed: NameCoreSeed, key: string): string[] {
  const config = seed.depositConfigs[key];
  requireValue(config, `the name-core seed has no deposit config for row ${key}`);
  return depositConfigFields.map(field => config[field]);
}

// The SIPA factories of name-core's root pins.
function pinnedSipaFactories(pins: FeaturePins): SipaFactories {
  return Object.fromEntries(
    sipaTypes.map(type => {
      const pin = pins[sipaFactoryContracts[type]];
      requireValue(pin, `the name-core pins have no ${type} SIPA factory`);
      return [type, pin.address.toLowerCase()];
    }),
  ) as SipaFactories;
}

// The pin variables of the name-core module. A missing pin is the zero hash, which only the fork measurement sees.
function sipaPinVariables(pins: FeaturePins): Record<string, string> {
  const zeroHash = `0x${'00'.repeat(32)}`;
  return Object.fromEntries(
    sipaTypes.flatMap(type => {
      const name = sipaFactoryContracts[type];
      const pin = pins[name];
      const child = pin?.created.find(item => item.getter === 'IMPLEMENTATION');
      return [
        [pinVariable(name), pin?.codeHash ?? zeroHash],
        [pinVariable(name, 'IMPLEMENTATION'), child?.codeHash ?? zeroHash],
      ];
    }),
  );
}

// The forwardingRows variable: the row writes that list name-core's factories on the table, chained in key order.
// Each listed row keeps its Portal and each listed factory its fees, so a change to either stops the run.
async function forwardingRowWrites(
  tableKey: string,
  table: string,
  tableRows: Record<string, TableRow>,
  rpc: string,
): Promise<{ rows: Json; last: string | null }> {
  const writes = await planRowWrites(createPublicClient({ transport: http(rpc) }), table as Address, tableRows);
  const rows: Json = {};
  let previous: string | null = null;
  for (const { key, row, listed, added } of writes) {
    const written = new Map(added.map(item => [item.sipaFactory.toLowerCase(), item]));
    const rowKey = sha256(Buffer.from(`${tableKey}/${key}`)).slice(0, 12);
    rows[rowKey] = {
      table: tableKey,
      bridge: key,
      previous,
      token: row.token,
      create: !listed,
      factories: added.map(item => [item.sipaFactory, item.beneficiaryFee.toString(), item.sweepTip.toString()]),
      beforePortal: listed ? row.portal : zeroAddress,
      checks: Object.fromEntries(
        sipaTypes.map(type => {
          const [factory, fees] = Object.entries(tableRows[key]!.factories).find(([, item]) => item.sipaType === type) ?? [];
          return [
            type,
            {
              written: factory !== undefined && written.has(factory),
              factory: factory ?? zeroAddress,
              beneficiaryFee: fees?.beneficiaryFee ?? '0',
              sweepTip: fees?.sweepTip ?? '0',
              before: listed
                ? { error: 'ForwardingTable__FactoryNotListed', args: [row.token, factory ?? zeroAddress] }
                : { error: 'ForwardingTable__TokenNotListed', args: [row.token] },
            },
          ];
        }),
      ),
    };
    previous = rowKey;
  }
  return { rows, last: previous };
}

// The name-core bindings of the root: the runtime pins of its SIPA factories, the address of its forwarding table and
// the address of each row's deposit subsidy. A first preparation of the root has none: it measures the pins on a fork.
export type NameCoreBindings = { pins: FeaturePins; forwardingTable: string; depositSubsidies: Record<string, string> };

// Root names inputs use producer keys. No fresh accounts, table, channel or bridge receipt is required. The rows of
// the seed's sweep fees are bridges of the root.
export async function nameCoreInputs(
  environment: string,
  id: string,
  tableKey: string,
  accounts: Awaited<ReturnType<typeof accountsInputs>>,
  table: ReturnType<typeof forwardingTableInputs>,
  bridges: Record<string, Awaited<ReturnType<typeof bridgeInputs>>>,
  store: Store,
  bindings: NameCoreBindings | undefined,
) {
  parseUnitId('nameCore', id);
  const { seed, sha256: seedSha256 } = readNameCoreSeed(environment, id);
  const account = accounts.variables.accounts.main;
  const owner = account.owner;
  requireValue(
    owner.toLowerCase() === table.variables.owner.toLowerCase(),
    'NAME_OWNER is not the forwarding-table owner',
  );
  const rows = Object.fromEntries(
    sweepFeeRows(seed.sweepFees).map(key => {
      const bridge = bridges[key];
      requireValue(bridge, `name-core row ${key} has no selected bridge`);
      return [
        key,
        {
          bridge: bridge.id,
          token: bridge.variables.underlyingAddress.toLowerCase(),
          portal: bridge.variables.portal.toLowerCase(),
          gadgets: bridge.gadgets,
        },
      ];
    }),
  );
  requireValue(
    new Set(Object.values(rows).map(row => row.token)).size === Object.keys(rows).length,
    'two rows of the name-core have the same token',
  );
  requireSeedRows(seed, rows);
  const feeTokenBridge = feeTokenRow(rows, seed.feeTokenAddress);
  // A registration deposits its minimum less the registration fee into the fee token's Portal. The Portal's global
  // limit is one of its immutables, which the code hash that the bridges file lists fixes.
  const feeBridge = bridges[feeTokenBridge]!;
  const rpc = stringField(process.env.ETH_RPC_URL, 'ETH_RPC_URL');
  const globalLimit = cast(rpc, feeBridge.variables.portal, 'GLOBAL_LIMIT()(uint256)').split(' ')[0]!;
  requireValue(
    BigInt(seed.registrationMin) <= BigInt(feeBridge.oxide.txAmountCap),
    `registration minimum exceeds the transaction amount cap of ${feeTokenBridge}`,
  );
  requireValue(
    BigInt(seed.registrationMin) < BigInt(globalLimit),
    `registration minimum exceeds the global limit of ${feeTokenBridge}`,
  );
  const current = readCurrent(store, nameCoreUnit, id);
  if (current)
    requireValue(
      sameIdentity(current.record.requires.accounts, accounts.identity),
      `accounts identity is fixed for name-core ${id}`,
    );
  const chain = environmentChain(environment);
  requireValue(
    liveCodeHash(seed.feeTokenAddress, rpc).toLowerCase() === seed.feeTokenCodeHash.toLowerCase(),
    'fee token code hash differs from its seed',
  );
  const observed = { chainId: chain.chainId, genesisHash: chain.genesisHash };
  let earlier: Handover = current ? current.record : { calls: {} };
  if (!current && (accounts.adoption || accounts.selection.previous)) {
    const registry =
      account.existing?.nameRegistry ?? readAccounts(store, accounts.selection.previous).contracts.nameRegistry;
    earlier = handoverFrom(
      store,
      {
        ...accounts.identity,
        ...(accounts.adoption && {
          adopted: {
            source: accounts.adoption.source,
            seedSha256: accounts.selection.adoption!.seedSha256,
            legacyNameCore: accounts.adoption.legacyNameCore,
          },
        }),
      },
      cast(rpc, registry, 'registrationController()(address)').toLowerCase(),
      cast(rpc, registry, 'resolver()(address)').toLowerCase(),
    );
  }
  const calls = earlier.calls;
  const factories = bindings && pinnedSipaFactories(bindings.pins);
  const registration = factories
    ? planRegistrationFactories({
        previous: earlier.registrationFactories,
        registrationFactory: factories.registration,
        droppedFactories: seed.droppedRegistrationFactories,
      })
    : { whitelist: [], dropped: [] };
  const tableRows = factories ? targetTableRows(rows, seed.sweepFees, factories) : undefined;
  const writes =
    tableRows && bindings
      ? await forwardingRowWrites(tableKey, bindings.forwardingTable, tableRows, rpc)
      : { rows: {}, last: null };
  // The current revision of this ID pointed the NameRegistry at its controller and resolver. A run that keeps its SIPA
  // factories leaves every listed row listing them, so the rows it writes only add tokens or SIPA types, and the
  // repoints wait for none of them: Etherplan refuses to give a completed call a prerequisite that has not run. A first
  // revision, or one with new factories, points the NameRegistry only after the last row it writes.
  const repointed =
    current !== undefined &&
    factories !== undefined &&
    sipaTypes.every(type => current.record.contracts[sipaFactoryContracts[type]]?.toLowerCase() === factories[type]);
  const mixer = etherplanMixer(environment, 'nameCore', id);
  const variables = {
    mixer,
    accounts: 'main',
    forwardingTable: tableKey,
    lastForwardingRow: repointed ? null : writes.last,
    feeTokenBridge,
    feeTokenAddress: seed.feeTokenAddress,
    feeTokenCodeHash: seed.feeTokenCodeHash,
    ...sipaPinVariables(bindings?.pins ?? {}),
    registrationMin: seed.registrationMin,
    registrationFee: seed.registrationFee,
    ...registrationFactoryChain(registration, factories?.registration),
    previousRegistrationController: calls.setRegistrationController ?? zeroAddress,
    previousResolver: calls.setResolver ?? zeroAddress,
  };
  // A row's subsidy holds the config and ceilings that a recorded revision set only while it is the recorded contract:
  // a redeployed subsidy starts with neither. A ceiling also holds only for the factory that it was set for.
  const sameSubsidy = (key: string) =>
    bindings !== undefined && current?.record.depositSubsidies[key] === bindings.depositSubsidies[key];
  const previousCeiling = (key: string, type: SipaType): [boolean, string] => {
    const recorded = calls[`setSweepGasCeiling_${key}_${type}`];
    const factory = current?.record.contracts[sipaFactoryContracts[type]];
    return sameSubsidy(key) && Array.isArray(recorded) && factory !== undefined && factory === factories?.[type]
      ? [true, String(recorded[1])]
      : [false, '0'];
  };
  const nameRows = Object.fromEntries(
    Object.entries(rows)
      .filter(([, row]) => row.gadgets.withdrawalSubsidyEnabled)
      .map(([key, row]) => [
        key,
        {
          nameCore: 'main',
          channel: 'main',
          bridge: key,
          constructorPortal: row.portal,
          mixer,
          owner,
          token: row.token,
          priceFeedAddress: row.gadgets.withdrawalPriceFeedAddress,
          priceFeedCodeHash: row.gadgets.withdrawalPriceFeedCodeHash,
          depositConfig: depositConfig(seed, key),
          previousDepositConfig: (sameSubsidy(key) && calls[`setDepositConfig_${key}`]) || ['0', '0', '0'],
          sweepGasCeilings: Object.fromEntries(
            sipaTypes
              .filter(type => seed.sweepGasCeilings[type] !== undefined)
              .map(type => [
                type.replaceAll('_', ''),
                { type, gas: seed.sweepGasCeilings[type]!, previous: previousCeiling(key, type) },
              ]),
          ),
        },
      ]),
  );
  return {
    variables,
    nameRows,
    forwardingRows: writes.rows,
    evidence: {
      id,
      seed,
      seedSha256,
      previous: current?.ref ?? null,
      owner,
      observed,
      resolverPin: resolverPins(),
      calls,
      accounts: accounts.identity,
      forwardingTable: table.id,
      rows: Object.keys(rows),
      sipaFactories: factories ?? null,
      registrationFactories: registration,
      tableRows: tableRows ?? null,
    },
  };
}

const depositSubsidyAbi = parseAbi([
  'function $depositConfig() view returns (uint256, uint256, uint256)',
  'function $sweepGasCeilings(address sipaFactory) view returns (bool listed, uint248 gas)',
]);

type Resolved = {
  accounts: AccountsReceipt;
  table: ForwardingTableReceipt;
  channel: ChannelReceipt;
  rows: Record<string, { bridge: string; portal: string; token: string; gadgets: BridgeGadgets }>;
  requires: Requires;
};

// The accounts, the forwarding table, the bridge of each row and the channel that a name-core revision binds, with the
// gadgets seed of each row's bridge. The table and the channel must be on the bridges' L2, because the factories route
// through the table and the deposit subsidies pay only the channel executor's relays.
function resolveNameCore(
  store: Store,
  environment: string,
  refs: { accounts: CatalogRef; forwardingTable: CatalogRef; bridges: Record<string, CatalogRef>; channel: CatalogRef },
): Resolved {
  const accounts = readAccounts(store, refs.accounts);
  const table = readForwardingTable(store, refs.forwardingTable);
  const channel = readRecord(store, channelUnit, refs.channel) as ChannelReceipt;
  const resolved = resolveRowBridges(store, refs.bridges);
  requireValue(
    accounts.l1ChainId === resolved.l1ChainId &&
      String(accounts.l1GenesisHash).toLowerCase() === resolved.l1GenesisHash.toLowerCase(),
    'the bridges are on another L1 chain than the accounts',
  );
  requireValue(table.rollupVersion === resolved.rollupVersion, 'the forwarding table is on another L2 than the bridges');
  const rows: Resolved['rows'] = {};
  for (const [key, { bridge, token }] of Object.entries(resolved.bridges)) {
    requireSameL2(channel, bridge, 'channel is on another L2 than the bridges');
    const gadgets = readBridgeGadgets(environment, bridge.id);
    rows[key] = { bridge: bridge.id, portal: bridge.portal.toLowerCase(), token, gadgets };
  }
  return {
    accounts,
    table,
    channel,
    rows,
    requires: {
      accounts: dependency('identity', refs.accounts, accounts),
      forwardingTable: dependency('identity', refs.forwardingTable, table),
      ...resolved.requires,
      channel: dependency('identity', refs.channel, channel),
    },
  };
}

// Publishes the name-core of the completed root. `evidence` is the name-core evidence of prepare_root_inputs. The
// accounts, forwarding-table, bridge and channel references are the revisions that this run published. `unit` is the
// result of the name-core module, and `row` gives the result of the name-row module of a row that has a deposit
// subsidy.
export async function publishNameCore(input: {
  bucket: string;
  environment: string;
  sourceCommit: string;
  evidence: Json;
  accounts: CatalogRef;
  forwardingTable: CatalogRef;
  bridges: Record<string, CatalogRef>;
  channel: CatalogRef;
  unit: UnitResult;
  row: (key: string) => UnitResult;
}): Promise<CatalogRef> {
  const { bucket, environment, evidence } = input;
  const id = parseUnitId('nameCore', evidence.id);
  const store = s3Store(bucket, environment);
  const seed = readNameCoreSeed(environment, id);
  requireValue(
    seed.sha256 === evidence.seedSha256 && JSON.stringify(resolverPins()) === JSON.stringify(evidence.resolverPin),
    'name-core seed or resolver pins changed since preparation',
  );
  const rowRefs = Object.fromEntries(
    sweepFeeRows(seed.seed.sweepFees).map(key => {
      const ref = input.bridges[key];
      requireValue(ref, `name-core row ${key} has no published bridge`);
      return [key, ref];
    }),
  );
  const resolved = resolveNameCore(store, environment, {
    accounts: input.accounts,
    forwardingTable: input.forwardingTable,
    bridges: rowRefs,
    channel: input.channel,
  });
  const { accounts, table } = resolved;
  const current = readCurrent(store, nameCoreUnit, id);
  const expected = evidence.previous === null ? null : parseRevisionRef(evidence.previous, environment, 'nameCore').ref;
  requireValue(sameRef(current?.ref, expected), 'name-core current receipt changed since preparation');
  const rpc = stringField(process.env.ETH_RPC_URL, 'ETH_RPC_URL');
  const contractAddress = (name: string) => unitResource(input.unit, 'contract', name).address.toLowerCase();
  const registry = accounts.contracts.nameRegistry;
  const controller = contractAddress('registrationController');
  const deployed = Object.fromEntries(
    sipaTypes.map(type => [type, contractAddress(sipaFactoryContracts[type])]),
  ) as SipaFactories;
  const pinned = record(evidence.sipaFactories, 'pinned SIPA factories');
  for (const type of sipaTypes)
    requireValue(deployed[type] === pinned[type], `the ${type} SIPA factory is not where the pins put it`);
  const implementations = Object.fromEntries(
    sipaTypes.map(type => [
      type,
      stringField(cast(rpc, deployed[type], 'IMPLEMENTATION()(address)'), `${type} SIPA implementation`, address).toLowerCase(),
    ]),
  ) as SipaFactories;
  const contracts: Required<NameCoreContracts> = {
    depositSIPAFactory: deployed.deposit,
    registrationSIPAFactory: deployed.registration,
    addPasskeySIPAFactory: deployed.add_passkey,
    depositSIPA: implementations.deposit,
    registrationSIPA: implementations.registration,
    addPasskeySIPA: implementations.add_passkey,
    namePortal: contractAddress('namePortal'),
    registrationController: controller,
    // A compile-time constant of RegistrationSIPA, not a deployment output.
    entryPoint: stringField(cast(rpc, implementations.registration, 'ENTRY_POINT()(address)'), 'EntryPoint', address),
    resolver: contractAddress('resolver'),
    resolverVerifier: contractAddress('resolverVerifier'),
    resolverTranscript: contractAddress('resolverTranscript'),
  };
  const registration = record(evidence.registrationFactories, 'registration factories');
  const whitelist = addressList(registration.whitelist, 'registration factories');
  const dropped = addressList(registration.dropped, 'dropped registration factories');
  const tableRows = targetTableRows(resolved.rows, seed.seed.sweepFees, deployed);
  requireValue(
    JSON.stringify(tableRows) === JSON.stringify(parseTableRows(evidence.tableRows, 'prepared forwarding-table rows')),
    'the forwarding-table rows changed since preparation',
  );
  const linked = (actual: string, expectedValue: string, what: string) =>
    requireValue(actual.toLowerCase() === expectedValue.toLowerCase(), `${what} does not match the deployed contracts`);
  // The deposit subsidy of each row that has one, with the settings that the name-core seed gives.
  const subsidized = Object.entries(resolved.rows).filter(([, row]) => row.gadgets.withdrawalSubsidyEnabled);
  const depositSubsidies: Record<string, string> = {};
  const subsidyCalls: Json = {};
  for (const [key] of subsidized) {
    depositSubsidies[key] = unitResource(input.row(key), 'contract', 'depositSubsidy').address.toLowerCase();
    subsidyCalls[`setDepositConfig_${key}`] = depositConfig(seed.seed, key);
    for (const [type, gas] of Object.entries(seed.seed.sweepGasCeilings))
      subsidyCalls[`setSweepGasCeiling_${key}_${type}`] = [true, gas];
  }
  const calls: Json = {
    ...subsidyCalls,
    setRegistrationController: controller,
    setResolver: contracts.resolver,
  };
  const previous = current?.record;
  // A new SIPA factory retires the one it replaces, with its implementation. They stay on chain, so their SIPAs still
  // sweep. A first factory for a SIPA type replaces nothing.
  const moved =
    previous &&
    sipaContracts.some(name => {
      const earlierAt = previous.contracts[name];
      return earlierAt !== undefined && earlierAt.toLowerCase() !== contracts[name].toLowerCase();
    });
  const retired = [
    ...((previous?.retired as Json[] | undefined) ?? []),
    ...(moved
      ? [
          {
            revision: current!.ref,
            ...Object.fromEntries(
              sipaContracts
                .filter(name => previous.contracts[name] !== undefined)
                .map(name => [name, previous.contracts[name]]),
            ),
          },
        ]
      : []),
  ];
  const receipt = {
    stage: 'deployed',
    requires: resolved.requires,
    sourceCommit: input.sourceCommit,
    owner: stringField(evidence.owner, 'owner', address),
    depositSubsidies,
    tableRows,
    seed: seed.seed,
    seedSha256: seed.sha256,
    resolverPin: resolverPins(),
    registrationFactories: whitelist,
    contracts,
    calls,
    retired,
    replaced: replacedContracts(
      previous?.contracts,
      Object.fromEntries(
        Object.entries(contracts).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      ),
    ),
    observed: record(evidence.observed, 'preflight observations'),
  };
  // A name-core that would publish nothing keeps its current revision. The links and the subsidy settings of a new
  // revision are read on the chain first.
  const unchanged = unchangedRevision(store, nameCoreUnit, id, receipt, { expected });
  if (unchanged) return unchanged;
  for (const type of sipaTypes)
    linked(
      cast(rpc, implementations[type], 'FORWARDING_TABLE()(address)'),
      table.table,
      `${type} SIPA forwarding table`,
    );
  linked(cast(rpc, registry, 'registrationController()(address)'), controller, 'NameRegistry controller');
  linked(cast(rpc, registry, 'resolver()(address)'), contracts.resolver, 'NameRegistry resolver');
  linked(
    cast(rpc, contracts.namePortal, 'ACCOUNT_FACTORY()(address)'),
    accounts.contracts.accountFactory,
    'NamePortal account factory',
  );
  for (const name of ['registrationSIPA', 'addPasskeySIPA'] as const) {
    linked(cast(rpc, contracts[name], 'NAME_REGISTRY()(address)'), registry, `${name} registry`);
    linked(
      cast(rpc, contracts[name], 'ACCOUNT_FACTORY()(address)'),
      accounts.contracts.accountFactory,
      `${name} account factory`,
    );
    linked(cast(rpc, contracts[name], 'NAME_PORTAL()(address)'), contracts.namePortal, `${name} NamePortal`);
  }
  linked(
    cast(rpc, contracts.addPasskeySIPA, 'ENTRY_POINT()(address)'),
    contracts.entryPoint,
    'AddPasskeySIPA EntryPoint',
  );
  linked(cast(rpc, controller, 'FEE_TOKEN()(address)'), seed.seed.feeTokenAddress, 'controller fee token');
  linked(cast(rpc, controller, 'NAME_REGISTRY()(address)'), registry, 'controller registry');
  linked(cast(rpc, contracts.resolver, 'NAME_REGISTRY()(address)'), registry, 'Resolver registry');
  linked(
    cast(rpc, contracts.resolver, 'DEPOSIT_SIPA_FACTORY()(address)'),
    contracts.depositSIPAFactory,
    'Resolver factory',
  );
  linked(cast(rpc, contracts.resolver, 'VERIFIER()(address)'), contracts.resolverVerifier, 'Resolver verifier');
  // The controller allows each factory of the whitelist, the current registration factory among them, and no dropped
  // one.
  requireValue(whitelist.includes(deployed.registration), 'the whitelist omits the current registration factory');
  for (const factory of whitelist)
    linked(cast(rpc, controller, 'isRegistrationFactory(address)(bool)', [factory]), 'true', `whitelisted ${factory}`);
  for (const factory of dropped)
    linked(cast(rpc, controller, 'isRegistrationFactory(address)(bool)', [factory]), 'false', `dropped ${factory}`);
  const client = createPublicClient({ transport: http(rpc) });
  // The table routes each row to its bridge's Portal, with the fees of name-core's factories.
  const missing = await planRowWrites(client, table.table as Address, tableRows);
  requireValue(
    missing.length === 0,
    `the forwarding table lacks rows ${missing.map(write => write.key).join(', ')} of the run`,
  );
  for (const [key, row] of subsidized) {
    const subsidy = depositSubsidies[key]!;
    linked(cast(rpc, subsidy, 'PORTAL()(address)'), row.portal, `row ${key} deposit subsidy Portal`);
    linked(
      cast(rpc, subsidy, 'EXECUTOR()(address)'),
      resolved.channel.executor.address,
      `row ${key} deposit subsidy executor`,
    );
    const config = await client.readContract({
      address: subsidy as Address,
      abi: depositSubsidyAbi,
      functionName: '$depositConfig',
    });
    requireValue(
      JSON.stringify(config.map(value => value.toString())) === JSON.stringify(depositConfig(seed.seed, key)),
      `row ${key} deposit config differs from the name-core seed`,
    );
    for (const [type, gas] of Object.entries(seed.seed.sweepGasCeilings)) {
      const [listed, ceiling] = await client.readContract({
        address: subsidy as Address,
        abi: depositSubsidyAbi,
        functionName: '$sweepGasCeilings',
        args: [deployed[type as SipaType] as Address],
      });
      requireValue(listed && ceiling.toString() === gas, `row ${key} ${type} sweep gas ceiling differs from the name-core seed`);
    }
  }
  return publishRevision(store, nameCoreUnit, id, receipt, { expected }).ref;
}

// The accounts a name-core revision is bound to, which must still have the identity it recorded.
export function nameCoreAccounts(store: Store, nameCore: NameCoreReceipt): AccountsReceipt {
  return readRequired(store, accountsUnit, nameCore.requires, 'accounts');
}

// The name-core seed a revision recorded.
export function nameCoreSeed(nameCore: NameCoreReceipt): NameCoreSeed {
  return parseNameCoreSeedDocument({ deployment: nameCore.seed }, { recorded: true });
}
