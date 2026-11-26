import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { type BridgeBody, bridgeUnit } from '../bridge/bridge_receipt.js';
import { type OxideBridge, type OxideDeployment, oxideDeployment } from '../bridge/bridges_file.js';
import { channelUnit } from '../channel/channel_record.js';
import { type Entry, entryUnit, isApp } from '../composer/compose_deployment.js';
import { rootBridgesFile, rootSelection } from '../deployment/prepare_root_inputs.js';
import { featureUnit } from '../feature/feature_record.js';
import { forwardingTableUnit } from '../forwarding_table/forwarding_table.js';
import { checkAccount } from '../lib/aws_param_helpers.js';
import { parseJson, record, requireValue, run, stringField } from '../lib/commands.js';
import { deployEnvironment } from '../lib/environment.js';
import { l1Rpc } from '../lib/l2.js';
import { bucketPattern } from '../lib/release_schema.js';
import { type CatalogRef, catalogPath, catalogPrefix, parseCatalogRef, sha256 } from '../lib/s3_catalog_store.js';
import type { UnitKind } from '../lib/unit_id.js';
import { type Requires, type UnitSpec, buildRecord, parseRecord, sameIdentity, unitDirectory, unitOfKey } from '../lib/unit_record.js';
import { deploymentProof, parseOwnerCalls } from '../lib/unit_result.js';
import { accountsUnit } from '../names/accounts.js';
import { liveCall, liveCodeHash } from '../names/common.js';
import { nameCoreUnit } from '../names/name_core.js';
import { operatorUnit } from '../resolver/operator.js';

// Adopting Oxide's unit records at a deploy target's switch-over (iac/oxide-periphery/README.md). Oxide's records
// bucket holds the records of the units that zk.money's root takes over, and of the resolver operators and app entries
// whose history zk.money's operator and compose jobs continue. An operator exports them with Oxide's
// credentials, converts them offline into zk.money's record format, and imports them into the periphery's records
// bucket with zk.money's credentials. No step runs in CI, and no step writes to a bucket of Oxide's.

type Json = Record<string, unknown>;
type CatalogObject = { sha256: string; base64: string };
// What export writes and convert reads, or what convert writes and import reads: catalog objects by key, and the
// revision that each unit directory's current.json names.
export type RecordsBundle = {
  format: typeof exportFormat | typeof importFormat;
  environment: string;
  catalogPrefix: string;
  selection: Json;
  pointers: Record<string, CatalogRef>;
  objects: Record<string, CatalogObject>;
} & Json;

const exportFormat = 'zkmoney-oxide-records-export-v1';
const importFormat = 'zkmoney-oxide-records-import-v1';

// The units of Oxide's that zk.money does not take over: bridge factories, TEE hosts, and the relayer fleets that app
// entries name. Export does not follow references into them.
const oxideUnits = ['deployments/bridge-factory/', 'deployments/host/', 'deployments/fleet/'];

const specs: Partial<Record<UnitKind, UnitSpec<unknown>>> = {
  bridge: bridgeUnit as UnitSpec<unknown>,
  channel: channelUnit as UnitSpec<unknown>,
  accounts: accountsUnit as UnitSpec<unknown>,
  nameCore: nameCoreUnit as UnitSpec<unknown>,
  forwardingTable: forwardingTableUnit as UnitSpec<unknown>,
  feature: featureUnit as UnitSpec<unknown>,
  operator: operatorUnit as UnitSpec<unknown>,
  entry: entryUnit as UnitSpec<unknown>,
};
// The unit kind and ID of a unit directory or of a revision in it, which zk.money may take over.
function unitOf(environment: string, key: string): { kind: UnitKind; id: string } | undefined {
  const prefix = catalogPrefix(environment);
  const unit = unitOfKey(key.startsWith(prefix) ? key.slice(prefix.length) : key);
  return unit && specs[unit.kind] ? unit : undefined;
}

function operatorOnly(command: string): void {
  requireValue(process.env.GITHUB_ACTIONS !== 'true', `${command} is an operator step of a switch-over; it never runs in CI`);
}

// Every catalog reference under the environment's prefix that a JSON value holds.
export function catalogRefs(value: unknown, environment: string): CatalogRef[] {
  const prefix = catalogPrefix(environment);
  if (Array.isArray(value)) return value.flatMap(item => catalogRefs(item, environment));
  if (value === null || typeof value !== 'object') return [];
  const item = value as Json;
  if (typeof item.path === 'string' && item.path.startsWith(prefix) && typeof item.sha256 === 'string') {
    return [parseCatalogRef(item, environment)];
  }
  return Object.values(item).flatMap(nested => catalogRefs(nested, environment));
}

// Whether an object is a JSON record whose catalog references export follows. A plan kept beside a unit's revisions
// is evidence in its own format: Oxide stored Terraform's binary plans as plans/<stage>/<sha256>/plan.json.
function holdsRefs(key: string): boolean {
  return key.endsWith('.json') && !key.includes('/plans/');
}

function encode(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

function readBundle(file: string, format: RecordsBundle['format']): RecordsBundle {
  const bundle = record(parseJson(readFileSync(file), file), file) as RecordsBundle;
  requireValue(bundle.format === format, `${file} is not a ${format} file`);
  for (const [key, object] of Object.entries(bundle.objects)) {
    requireValue(sha256(Buffer.from(object.base64, 'base64')) === object.sha256, `${key} differs from its SHA-256`);
  }
  return bundle;
}

function writeBundle(file: string, bundle: RecordsBundle): void {
  writeFileSync(file, encode(bundle), { flag: 'wx', mode: 0o600 });
}

function bytesOf(bundle: RecordsBundle, ref: CatalogRef): Buffer {
  const object = bundle.objects[ref.path];
  requireValue(object && object.sha256 === ref.sha256, `the records lack ${ref.path}`);
  return Buffer.from(object.base64, 'base64');
}

function jsonOf(bundle: RecordsBundle, ref: CatalogRef): Json {
  return record(parseJson(bytesOf(bundle, ref), ref.path), ref.path);
}

// The unit directories whose records zk.money's root preparation reads: the selected units, and every name-core of
// the environment, because a first name-core revision on existing accounts looks for the one it takes over from.
function selectedDirectories(selection: ReturnType<typeof rootSelection>): string[] {
  return [
    ...Object.values(selection.bridgeIds).map(id => unitDirectory('bridge', id)),
    ...Object.values(selection.tableIds).map(id => unitDirectory('forwardingTable', id)),
    ...Object.values(selection.featureIds).map(id => unitDirectory('feature', id)),
    ...(selection.channelId ? [unitDirectory('channel', selection.channelId)] : []),
    ...(selection.accountsId ? [unitDirectory('accounts', selection.accountsId)] : []),
    ...(selection.coreId ? [unitDirectory('nameCore', selection.coreId)] : []),
  ];
}

// export_oxide_records SELECTION_JSON OXIDE_RECORDS_BUCKET OXIDE_REGION OUTPUT_FILE, with Oxide's read-only
// credentials. SELECTION_JSON is the root selection of the switch-over's dispatch inputs. It reads the current revision
// of each selected unit, of every name-core and resolver operator, and of every app deployment's entry, so that the
// operator and the entry continue their history. It reads every catalog object that they reference, history
// included, except Oxide's own units. It writes OUTPUT_FILE readable by its owner only.
export function exportOxideRecords(args: string[]): void {
  const [selectionFile, bucket, region, output, ...extra] = args;
  requireValue(
    selectionFile && bucket && region && output && extra.length === 0,
    'usage: export_oxide_records SELECTION_JSON OXIDE_RECORDS_BUCKET OXIDE_REGION OUTPUT_FILE',
  );
  operatorOnly('export_oxide_records');
  requireValue(bucketPattern.test(bucket) && /^[a-z]{2}-[a-z]+-[0-9]$/.test(region), 'invalid Oxide records bucket or region');
  const selection = record(parseJson(readFileSync(selectionFile), 'root selection'), 'root selection');
  const parsed = rootSelection(selection);
  const { environment } = parsed;
  const prefix = catalogPrefix(environment);
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'oxide-records-'));
  const s3 = (s3Args: string[]) =>
    run('aws', ['s3api', ...s3Args, '--region', region, '--output', 'json', '--no-cli-pager'], {
      allowFailure: true,
      maxBuffer: 64 * 1024 * 1024,
    });
  const get = (key: string): Buffer | undefined => {
    const file = path.join(temporary, 'object');
    const result = s3(['get-object', '--bucket', bucket, '--key', key, file]);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      requireValue(/NoSuchKey|Not Found|404/.test(result.stderr), `cannot read ${key}: ${result.stderr.trim()}`);
      return undefined;
    }
    return readFileSync(file);
  };
  // The unit directories below `directory` that have a current revision.
  const currentDirectories = (directory: string): string[] => {
    const listing = s3(['list-objects-v2', '--bucket', bucket, '--prefix', `${prefix}${directory}/`]);
    requireValue(listing.status === 0, `cannot list Oxide's ${directory}: ${listing.stderr.trim()}`);
    const contents = (record(parseJson(listing.stdout || '{}', 'listing'), 'listing').Contents ?? []) as Json[];
    const pattern = new RegExp(`^(${directory}/[a-z0-9-]+)/current\\.json$`);
    return contents
      .map(item => pattern.exec(String(item.Key).slice(prefix.length))?.[1])
      .filter((found): found is string => found !== undefined);
  };
  try {
    const bundle: RecordsBundle = { format: exportFormat, environment, catalogPrefix: prefix, selection, pointers: {}, objects: {} };
    const queue: CatalogRef[] = [];
    const fetch = (ref: CatalogRef): Buffer => {
      const bytes = get(ref.path);
      requireValue(bytes && sha256(bytes) === ref.sha256, `Oxide's catalog lacks ${ref.path} or it differs from its SHA-256`);
      return bytes;
    };
    // Keeps one catalog object, and queues the references it holds.
    const keep = (ref: CatalogRef, bytes: Buffer) => {
      bundle.objects[ref.path] = { sha256: ref.sha256, base64: bytes.toString('base64') };
      if (holdsRefs(ref.path)) queue.push(...catalogRefs(parseJson(bytes, ref.path), environment));
    };
    const current = (directory: string): CatalogRef => {
      const bytes = get(catalogPath(environment, `${directory}/current.json`));
      requireValue(bytes, `Oxide's records have no current revision of ${directory}`);
      return parseCatalogRef(parseJson(bytes, `${directory}/current.json`), environment, `${directory}/`);
    };
    const directories = [
      ...new Set([
        ...selectedDirectories(parsed),
        ...currentDirectories('deployments/name-core'),
        ...currentDirectories('deployments/resolver-operator'),
      ]),
    ].sort();
    for (const directory of directories) bundle.pointers[directory] = current(directory);
    // Oxide also writes bridge deployments' entries; zk.money composes only the apps.
    for (const directory of currentDirectories('deployments/entry')) {
      const ref = current(directory);
      const bytes = fetch(ref);
      const value = record(parseJson(bytes, ref.path), ref.path);
      if (!isApp(record(value.entry, `${directory} entry`) as unknown as Entry)) continue;
      bundle.pointers[directory] = ref;
      keep(ref, bytes);
    }
    queue.push(...Object.values(bundle.pointers));
    const skipped = new Set<string>();
    while (queue.length > 0) {
      const ref = queue.shift()!;
      if (bundle.objects[ref.path]) continue;
      if (oxideUnits.some(unit => ref.path.startsWith(`${prefix}${unit}`))) {
        skipped.add(ref.path);
        continue;
      }
      keep(ref, fetch(ref));
    }
    writeBundle(output, bundle);
    console.log(
      JSON.stringify(
        {
          environment,
          bucket,
          output,
          pointers: bundle.pointers,
          objects: Object.keys(bundle.objects).length,
          bytes: Object.values(bundle.objects).reduce((total, object) => total + object.base64.length * 0.75, 0),
          notFollowed: [...skipped].sort(),
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

// The live chain, read-only.
export type Chain = { codeHash(address: string): string; call(address: string, signature: string): string };

export function liveChain(rpc: string): Chain {
  return { codeHash: address => liveCodeHash(address, rpc), call: (address, signature) => liveCall(rpc, address, signature) };
}

const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();
const emptyCodeHash = '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470';
const gadgets = [
  'plainWithdrawalExecutor',
  'withdrawalSubsidy',
  'stablecoinWithdrawalExecutor',
  'stablecoinWithdrawalSubsidy',
  'fpcFunder',
] as const;

function requireCode(chain: Chain, address: string, what: string, codeHash?: string): void {
  const live = chain.codeHash(address);
  requireValue(!/^0x0{64}$/.test(live) && !same(live, emptyCodeHash), `${what} at ${address} has no code`);
  requireValue(codeHash === undefined || same(live, codeHash), `${what} at ${address} has code ${live}, not ${codeHash}`);
}

// zk.money's record of a bridge from Oxide's: the bridge as the bridges file lists it, the gadgets that Oxide's root
// deployed for its Portal, and the owner calls on those gadgets. It refuses unless Oxide's record agrees with the
// bridges file and the chain has the code that both name.
export function adoptedBridge(
  environment: string,
  oxide: Json,
  deployment: OxideDeployment,
  listed: OxideBridge,
  bridgesFile: { url: string; sha256: string },
  chain: Chain,
): BridgeBody {
  const id = listed.bridgeId;
  requireValue(oxide.kind === 'bridge' && oxide.id === id, `Oxide's record is not bridge ${id}`);
  const field = (name: string) => stringField(oxide[name], `Oxide's bridge ${id} ${name}`);
  const agree = (name: string, value: unknown, listedName = name) =>
    requireValue(same(field(name), value), `the bridges file lists another ${listedName} for ${id} than Oxide's record`);
  agree('portal', listed.portal);
  agree('token', listed.l2Token, 'l2Token');
  agree('txAmountCap', listed.l2TokenImmutables.maxNoteAmount, 'maxNoteAmount');
  agree('rollupVersion', deployment.rollupVersion);
  agree('teeRegistry', deployment.teeRegistry);
  agree('portalFactory', deployment.portalFactory);
  for (const name of [
    'proverSubsidy',
    'firstProverProofSubmitter',
    'frozenNotesRefundVerifier',
    'frozenDepositsRefundVerifier',
    'unprocessedDepositRefundVerifier',
    'frozenNotesRefundVkSha256',
    'frozenDepositsRefundVkSha256',
    'unprocessedDepositRefundVkSha256',
  ] as const) {
    agree(name, listed[name]);
  }
  for (const [name, address] of Object.entries(listed.published)) {
    if (oxide[name] !== undefined) agree(name, address);
  }
  requireValue(oxide.l1ChainId === deployment.chainId, `Oxide's bridge ${id} is on another L1 than the bridges file`);
  const portalDeployment = deploymentProof(oxide.portalDeployment, `Oxide's bridge ${id} portalDeployment`);
  requireValue(
    same(portalDeployment.codeHash, listed.portalCodeHash),
    `the bridges file lists another Portal code hash for ${id} than Oxide's record`,
  );
  const periphery = record(oxide.peripheryDeployment, `Oxide's bridge ${id} peripheryDeployment`);
  const gadgetDeployment = Object.fromEntries(
    gadgets.map(name => [name, deploymentProof(periphery[name], `Oxide's bridge ${id} ${name} deployment`)]),
  ) as BridgeBody['gadgetDeployment'];
  requireCode(chain, listed.portal, `Portal of ${id}`, listed.portalCodeHash);
  requireCode(chain, listed.underlying, `underlying token of ${id}`, listed.underlyingCodeHash);
  for (const name of gadgets) requireCode(chain, field(name), `${name} of ${id}`, gadgetDeployment[name].codeHash);
  const owned = new Set(gadgets.map(name => field(name).toLowerCase()));
  const claimFpc = record(oxide.claimFpc, `Oxide's bridge ${id} claimFpc`);
  return {
    workspace: environment,
    sourceCommit: field('sourceCommit'),
    ownerCalls: Object.fromEntries(
      Object.entries(parseOwnerCalls(oxide.ownerCalls ?? {})).filter(([, call]) => owned.has(call.address.toLowerCase())),
    ),
    bridgesFile: { url: bridgesFile.url, sha256: bridgesFile.sha256, deploymentId: deployment.deploymentId },
    seed: parseCatalogRef(oxide.seed, environment, `deployments/seeds/bridges/${id}/`),
    l1ChainId: deployment.chainId,
    l1GenesisHash: field('l1GenesisHash'),
    rollupVersion: field('rollupVersion'),
    rollup: field('rollup'),
    portal: listed.portal,
    portalCodeHash: listed.portalCodeHash,
    token: field('token'),
    underlying: listed.underlying,
    underlyingCodeHash: listed.underlyingCodeHash,
    txAmountCap: field('txAmountCap'),
    deployedAtBlock: listed.deployedAtBlock,
    l2TokenImmutables: listed.l2TokenImmutables,
    teeRegistry: field('teeRegistry'),
    portalFactory: field('portalFactory'),
    portalOwner: deployment.portalOwner,
    proverSubsidy: field('proverSubsidy'),
    firstProverProofSubmitter: field('firstProverProofSubmitter'),
    frozenNotesRefundVerifier: field('frozenNotesRefundVerifier'),
    frozenDepositsRefundVerifier: field('frozenDepositsRefundVerifier'),
    unprocessedDepositRefundVerifier: field('unprocessedDepositRefundVerifier'),
    frozenNotesRefundVkSha256: field('frozenNotesRefundVkSha256'),
    frozenDepositsRefundVkSha256: field('frozenDepositsRefundVkSha256'),
    unprocessedDepositRefundVkSha256: field('unprocessedDepositRefundVkSha256'),
    withdrawalSubsidy: field('withdrawalSubsidy'),
    withdrawalPriceFeed: field('withdrawalPriceFeed'),
    plainWithdrawalExecutor: field('plainWithdrawalExecutor'),
    stablecoinWithdrawalExecutor: field('stablecoinWithdrawalExecutor'),
    stablecoinWithdrawalSubsidy: field('stablecoinWithdrawalSubsidy'),
    fpcFunder: field('fpcFunder'),
    claimFpc: {
      beneficiary: String(claimFpc.beneficiary),
      classId: String(claimFpc.classId),
      salt: String(claimFpc.salt),
      passwordHash: String(claimFpc.passwordHash),
    },
    gadgetDeployment,
  };
}

// Fails unless the NameRegistry of the accounts links the controller and the resolver of the name-core.
export function requireRegistryLinks(accounts: Json, nameCore: Json, chain: Chain): void {
  const registry = String(record(accounts.contracts, 'accounts contracts').nameRegistry);
  const contracts = record(nameCore.contracts, 'name-core contracts');
  for (const [getter, name] of [
    ['registrationController()(address)', 'registrationController'],
    ['resolver()(address)', 'resolver'],
  ] as const) {
    const live = chain.call(registry, getter);
    requireValue(
      same(live, contracts[name]),
      `the NameRegistry ${registry} points at ${name} ${live}, not the ${String(contracts[name])} of ${String(nameCore.id)}`,
    );
  }
}

function envelopeless(value: Json): Json {
  const { kind: _kind, id: _id, environment: _environment, anchorSha256: _anchor, previous: _previous, ...body } = value;
  return body;
}

// The records in zk.money's format. Each selected bridge gets a first revision in zk.money's format; every current
// revision that depends on a revision this replaces names the new one instead, and gets a revision whose `previous`
// is Oxide's. A unit whose anchor depends on a bridge's, such as a Sky feature, gets a new anchor. Everything else
// keeps Oxide's bytes. Oxide's bridge revisions stay out, so a history revision can name one that is not there.
export function convertRecords(
  exported: RecordsBundle,
  deployment: OxideDeployment,
  bridgesFile: { url: string; sha256: string },
  chain: Chain,
): RecordsBundle & { conversions: Json[]; unresolvedHistory: string[] } {
  const { environment } = exported;
  const selection = rootSelection(exported.selection);
  requireValue(
    selection.oxideDeploymentId === deployment.deploymentId,
    `the records were exported for ${selection.oxideDeploymentId}, not ${deployment.deploymentId}`,
  );
  const out: RecordsBundle = { ...exported, format: importFormat, pointers: { ...exported.pointers }, objects: {} };
  for (const [key, object] of Object.entries(exported.objects)) {
    if (unitOf(environment, key)?.kind !== 'bridge') out.objects[key] = object;
  }
  const replaced = new Map<string, { ref: CatalogRef; value: Json }>();
  const conversions: Json[] = [];
  const add = (directory: string, value: Json, from: CatalogRef) => {
    const bytes = encode(value);
    const ref = { path: catalogPath(environment, `${directory}/${sha256(bytes)}.json`), sha256: sha256(bytes) };
    out.objects[ref.path] = { sha256: ref.sha256, base64: bytes.toString('base64') };
    out.pointers[directory] = ref;
    replaced.set(from.path, { ref, value });
    conversions.push({ directory, from: from.path, to: ref.path, anchorSha256: value.anchorSha256 });
  };
  for (const [key, id] of Object.entries(selection.bridgeIds)) {
    const directory = unitDirectory('bridge', id);
    const from = exported.pointers[directory];
    requireValue(from, `the records lack bridge ${id}`);
    const listed = deployment.bridges[key];
    requireValue(listed?.bridgeId === id, `${deployment.deploymentId} does not list bridge ${id} under key ${key}`);
    const body = adoptedBridge(environment, jsonOf(exported, from), deployment, listed, bridgesFile, chain);
    add(directory, buildRecord(bridgeUnit, environment, id, { ...body, stage: 'verified', requires: {} }, null), from);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const [directory, from] of Object.entries(out.pointers)) {
      if (replaced.has(from.path) || conversions.some(item => item.to === from.path)) continue;
      const value = jsonOf(out, from);
      const requires = record(value.requires, `${directory} requires`) as Requires;
      if (!Object.values(requires).some(dep => replaced.has(dep.ref.path))) continue;
      const unit = unitOf(environment, directory)!;
      const next = Object.fromEntries(
        Object.entries(requires).map(([role, dep]) => {
          const target = replaced.get(dep.ref.path);
          return [role, target ? { ...dep, anchorSha256: target.value.anchorSha256, ref: target.ref } : dep];
        }),
      ) as Requires;
      const candidate = { ...envelopeless(value), stage: String(value.stage), requires: next };
      add(directory, buildRecord(specs[unit.kind]!, environment, unit.id, candidate, from), from);
      changed = true;
    }
  }
  // Every current revision parses as zk.money's, and every dependency of a selected unit names a revision here that
  // has the identity it recorded. The other name-cores are history: only their current revisions are read.
  const selected = new Set(selectedDirectories(selection));
  const current = new Map<string, Json>();
  for (const [directory, ref] of Object.entries(out.pointers)) {
    const unit = unitOf(environment, directory);
    requireValue(unit, `${directory} is not a unit that zk.money takes over`);
    const value = parseRecord(specs[unit.kind]!, jsonOf(out, ref), environment, ref) as unknown as Json;
    if (!selected.has(directory)) continue;
    current.set(directory, value);
    for (const [role, dep] of Object.entries(record(value.requires, 'requires') as Requires)) {
      const upstream = unitOf(environment, dep.ref.path);
      requireValue(upstream && specs[upstream.kind] && out.objects[dep.ref.path], `${directory} requires.${role} is not here`);
      const target = parseRecord(specs[upstream.kind]!, jsonOf(out, dep.ref), environment, dep.ref);
      requireValue(sameIdentity(dep, target), `${directory} requires.${role} recorded another identity than it has`);
    }
  }
  // The chain still has what the selected units' current revisions name.
  const nameCore = selection.coreId ? current.get(unitDirectory('nameCore', selection.coreId)) : undefined;
  const accounts = selection.accountsId ? current.get(unitDirectory('accounts', selection.accountsId)) : undefined;
  if (nameCore && accounts) requireRegistryLinks(accounts, nameCore, chain);
  for (const [directory, value] of current) {
    const unit = unitOf(environment, directory)!;
    const contracts = value.contracts && typeof value.contracts === 'object' ? (value.contracts as Json) : {};
    for (const [name, entry] of Object.entries(contracts)) {
      if (typeof entry === 'string') requireCode(chain, entry, `${unit.id} ${name}`);
      else if (entry && typeof entry === 'object' && typeof (entry as Json).address === 'string') {
        const { address, codeHash } = entry as { address: string; codeHash?: string };
        requireCode(chain, address, `${unit.id} ${name}`, codeHash);
      }
    }
    if (unit.kind === 'forwardingTable') requireCode(chain, String(value.table), `${unit.id} table`);
  }
  const unresolvedHistory = [
    ...new Set(
      Object.entries(out.objects)
        .filter(([key]) => holdsRefs(key))
        .flatMap(([key, object]) => catalogRefs(parseJson(Buffer.from(object.base64, 'base64'), key), environment))
        .filter(ref => !out.objects[ref.path])
        .map(ref => ref.path),
    ),
  ].sort();
  for (const directory of selected) {
    const ref = out.pointers[directory]!;
    const missing = catalogRefs(jsonOf(out, ref), environment).filter(
      nested => !out.objects[nested.path] && !oxideUnits.some(unit => nested.path.startsWith(`${out.catalogPrefix}${unit}`)),
    );
    requireValue(missing.length === 0, `${ref.path} names ${missing.map(item => item.path).join(', ')}, which is not here`);
  }
  return { ...out, bridgesFile, conversions, unresolvedHistory };
}

// convert_oxide_records EXPORT_FILE OUTPUT_FILE. Offline but for read-only chain calls (ETH_RPC_URL) and the bridges
// file under the target's oxidePeriphery.bridgeSite (or OXIDE_BRIDGES_FILE, a saved copy of it).
export function convertOxideRecords(args: string[]): void {
  const [input, output, ...extra] = args;
  requireValue(input && output && extra.length === 0, 'usage: convert_oxide_records EXPORT_FILE OUTPUT_FILE');
  operatorOnly('convert_oxide_records');
  const exported = readBundle(input, exportFormat);
  const file = rootBridgesFile(exported.environment);
  const selection = rootSelection(exported.selection);
  const converted = convertRecords(
    exported,
    oxideDeployment(file, selection.oxideDeploymentId),
    { url: file.url, sha256: file.sha256 },
    liveChain(l1Rpc()),
  );
  writeBundle(output, converted);
  console.log(
    JSON.stringify(
      {
        environment: converted.environment,
        output,
        bridgesFile: converted.bridgesFile,
        conversions: converted.conversions,
        pointers: Object.keys(converted.pointers).length,
        objects: Object.keys(converted.objects).length,
        unresolvedHistory: converted.unresolvedHistory,
      },
      null,
      2,
    ),
  );
}

// A records bucket, as import uses it. `create` writes only an absent key, and gives false when the key exists.
export type RecordsBucket = { exists(key: string): boolean; create(key: string, bytes: Buffer): boolean; read(key: string): Buffer };

export function s3RecordsBucket(bucket: string, region: string, temporary: string): RecordsBucket {
  const s3 = (s3Args: string[]) =>
    run('aws', ['s3api', ...s3Args, '--bucket', bucket, '--region', region, '--output', 'json', '--no-cli-pager'], {
      allowFailure: true,
    });
  const failed = (result: ReturnType<typeof s3>, absent: RegExp, what: string) => {
    if (result.error) throw result.error;
    if (result.status === 0) return false;
    requireValue(absent.test(result.stderr), `${what}: ${result.stderr.trim()}`);
    return true;
  };
  return {
    exists: key => !failed(s3(['head-object', '--key', key]), /Not Found|404|NoSuchKey/, `cannot read ${key}`),
    create: (key, bytes) => {
      const file = path.join(temporary, 'object');
      writeFileSync(file, bytes, { mode: 0o600 });
      const checksum = Buffer.from(sha256(bytes), 'hex').toString('base64');
      return !failed(
        s3([
          'put-object',
          '--key',
          key,
          '--body',
          file,
          '--content-type',
          'application/json',
          '--checksum-sha256',
          checksum,
          '--if-none-match',
          '*',
        ]),
        /PreconditionFailed|412/,
        `cannot write ${key}`,
      );
    },
    read: key => {
      const file = path.join(temporary, 'read');
      requireValue(s3(['get-object', '--key', key, file]).status === 0, `cannot read back ${key}`);
      return readFileSync(file);
    },
  };
}

// Writes the converted records: the objects, then each current.json pointer. It refuses before it writes anything
// when the bucket has one of these keys, and stops when one appears during the import. It reads every key back.
export function importRecords(bundle: RecordsBundle, bucket: RecordsBucket): { objects: number; pointers: number } {
  const writes: [string, Buffer][] = [
    ...Object.keys(bundle.objects)
      .sort()
      .map((key): [string, Buffer] => [key, Buffer.from(bundle.objects[key]!.base64, 'base64')]),
    ...Object.keys(bundle.pointers)
      .sort()
      .map((directory): [string, Buffer] => [
        catalogPath(bundle.environment, `${directory}/current.json`),
        encode(bundle.pointers[directory]),
      ]),
  ];
  const present = writes.map(([key]) => key).filter(key => bucket.exists(key));
  requireValue(
    present.length === 0,
    `the records bucket already has ${present.length} of these keys, so nothing was written: ${present.slice(0, 5).join(', ')}`,
  );
  for (const [index, [key, bytes]] of writes.entries()) {
    requireValue(bucket.create(key, bytes), `${key} appeared during the import; it stopped after ${index} of ${writes.length} keys`);
  }
  for (const [key, bytes] of writes) requireValue(bucket.read(key).equals(bytes), `${key} reads back other bytes`);
  return { objects: Object.keys(bundle.objects).length, pointers: Object.keys(bundle.pointers).length };
}

// import_oxide_records CONVERTED_FILE RECORDS_BUCKET, with the deploy target's credentials. RECORDS_BUCKET is the
// target's records bucket, the fact records/bucket of iac/oxide-periphery.
export function importOxideRecords(args: string[]): void {
  const [input, bucket, ...extra] = args;
  requireValue(input && bucket && extra.length === 0, 'usage: import_oxide_records CONVERTED_FILE RECORDS_BUCKET');
  operatorOnly('import_oxide_records');
  requireValue(bucketPattern.test(bucket), 'invalid records bucket');
  const bundle = readBundle(input, importFormat);
  requireValue(bundle.catalogPrefix === catalogPrefix(bundle.environment), 'the records have another catalog prefix');
  for (const key of Object.keys(bundle.objects)) parseCatalogRef({ path: key, sha256: bundle.objects[key]!.sha256 }, bundle.environment);
  checkAccount(bundle.environment);
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'records-import-'));
  try {
    const written = importRecords(bundle, s3RecordsBucket(bucket, deployEnvironment(bundle.environment).region, temporary));
    console.log(JSON.stringify({ environment: bundle.environment, bucket, ...written }, null, 2));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
