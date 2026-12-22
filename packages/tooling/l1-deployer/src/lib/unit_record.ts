import { hex64, record, requireValue, stringField } from './commands.js';
import { deployEnvironment } from './environment.js';
import {
  type CatalogPointer,
  type CatalogRef,
  catalogPath,
  fetchCatalogJson,
  listCatalogObjects,
  parseCatalogRef,
  publishCatalogJson,
  readCatalogPointer,
  sha256,
  writeCatalogPointer,
} from './s3_catalog_store.js';
import { type UnitKind, parseUnitId, unitKinds } from './unit_id.js';

type Json = Record<string, unknown>;

export type Pin = 'exact' | 'identity';
export type UnitIdentity = { kind: UnitKind; id: string; anchorSha256: string };
export type Dependency = UnitIdentity & { pin: Pin; ref: CatalogRef };
export type Requires = Record<string, Dependency>;

export type Envelope = {
  kind: UnitKind;
  id: string;
  environment: string;
  stage: string;
  anchorSha256: string;
  previous: CatalogRef | null;
  requires: Requires;
};
const envelopeFields: readonly string[] = [
  'kind',
  'id',
  'environment',
  'stage',
  'anchorSha256',
  'previous',
  'requires',
];

export type UnitRecord<B> = Envelope & B & Json;
export type Candidate<B> = B & Json & { stage: string; requires: Requires };

export type UnitSpec<B> = {
  kind: UnitKind;
  stages: readonly string[];
  anchoredBy: readonly string[] | ((requires: Requires) => readonly string[]);
  fixed(body: B): Json;
  facts(body: B): unknown;
  parseBody(value: Json, envelope: Omit<Envelope, 'anchorSha256'>): B;
};

export type Store = {
  environment: string;
  fetch(ref: CatalogRef): unknown;
  list(prefix: string): string[];
  publish(directory: string, value: unknown): CatalogRef;
  pointer(directory: string): CatalogPointer | undefined;
  movePointer(directory: string, ref: CatalogRef, from: CatalogPointer | undefined): void;
};

let pointers: Map<string, CatalogPointer | undefined> | undefined;

export function rememberPointers(): () => void {
  pointers = new Map();
  return () => {
    pointers = undefined;
  };
}

export function s3Store(bucket: string, environment: string): Store {
  const key = (directory: string) => `${bucket} ${environment} ${directory}`;
  return {
    environment,
    fetch: ref => fetchCatalogJson(bucket, ref),
    list: prefix => listCatalogObjects(bucket, environment, prefix),
    publish: (directory, value) => publishCatalogJson(bucket, environment, directory, value),
    pointer: directory => {
      const read = () => readCatalogPointer(bucket, environment, `${directory}/current.json`, `${directory}/`);
      if (!pointers) return read();
      if (!pointers.has(key(directory))) pointers.set(key(directory), read());
      return pointers.get(key(directory));
    },
    movePointer: (directory, ref, from) => {
      pointers?.delete(key(directory));
      writeCatalogPointer(bucket, environment, `${directory}/current.json`, ref, from);
    },
  };
}

const directories: Record<UnitKind, string> = {
  bridgeFactory: 'bridge-factory',
  bridge: 'bridge',
  channel: 'channel',
  fleet: 'fleet',
  relayer: 'relayer',
  accounts: 'accounts',
  nameCore: 'name-core',
  forwardingTable: 'forwarding-table',
  operator: 'resolver-operator',
  feature: 'feature',
  fees: 'fees',
  entry: 'entry',
};
const kindNames: Record<UnitKind, string> = {
  bridgeFactory: 'bridge factory',
  bridge: 'bridge',
  channel: 'channel',
  fleet: 'fleet',
  relayer: 'relayer',
  accounts: 'accounts',
  nameCore: 'name core',
  forwardingTable: 'forwarding table',
  operator: 'resolver operator',
  feature: 'feature',
  fees: 'fees',
  entry: 'deployment',
};

export function unitDirectory(kind: UnitKind, id: string): string {
  return `deployments/${directories[kind]}/${parseUnitId(kind, id)}`;
}

export function parseRevisionRef(
  value: unknown,
  environment: string,
  kind: UnitKind,
  what = `${kindNames[kind]} reference`,
): { ref: CatalogRef; id: string } {
  const prefix = `deployments/${directories[kind]}/`;
  const ref = parseCatalogRef(value, environment, prefix);
  const [id, file, ...rest] = ref.path.slice(catalogPath(environment, prefix).length).split('/');
  requireValue(
    id && file === `${ref.sha256}.json` && rest.length === 0,
    `${what} is not a ${kindNames[kind]} revision: ${ref.path}`,
  );
  return { ref, id: parseUnitId(kind, id, `${what} ID`) };
}

export function sameRef(a: CatalogRef | null | undefined, b: CatalogRef | null | undefined): boolean {
  return (a ?? null) === null ? (b ?? null) === null : a!.path === b?.path && a!.sha256 === b.sha256;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Json;
    return `{${Object.keys(object)
      .filter(key => object[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function canonicalSha256(value: unknown): string {
  return sha256(Buffer.from(canonical(value).toLowerCase()));
}

function same(a: unknown, b: unknown): boolean {
  return canonical(a).toLowerCase() === canonical(b).toLowerCase();
}

export function identity(unit: UnitIdentity): UnitIdentity {
  return { kind: unit.kind, id: unit.id, anchorSha256: unit.anchorSha256 };
}

export function sameIdentity(a: UnitIdentity | undefined, b: UnitIdentity | undefined): boolean {
  return a !== undefined && b !== undefined && a.kind === b.kind && a.id === b.id && a.anchorSha256 === b.anchorSha256;
}

export function dependency(pin: Pin, ref: CatalogRef, upstream: UnitIdentity): Dependency {
  const environment = deployEnvironment().name;
  requireValue(
    ref.path === catalogPath(environment, `${unitDirectory(upstream.kind, upstream.id)}/${ref.sha256}.json`),
    `${ref.path} is not a revision of ${upstream.id}`,
  );
  return { ...identity(upstream), pin, ref };
}

export function requireDependency(requires: Requires, role: string, kind: UnitKind, pin: Pin): Dependency {
  const upstream = requires[role];
  requireValue(
    upstream?.kind === kind && upstream.pin === pin,
    `requires.${role} must be an ${pin} dependency on a ${kindNames[kind]}`,
  );
  return upstream;
}

export function requireSatisfied(
  dep: Dependency | undefined,
  ref: CatalogRef,
  upstream: UnitIdentity,
  message: string,
): void {
  requireValue(
    dep !== undefined && (dep.pin === 'exact' ? sameRef(dep.ref, ref) : sameIdentity(dep, upstream)),
    message,
  );
}

export function anchorRoles<B>(spec: UnitSpec<B>, requires: Requires): readonly string[] {
  return typeof spec.anchoredBy === 'function' ? spec.anchoredBy(requires) : spec.anchoredBy;
}

export function anchorSha256<B>(spec: UnitSpec<B>, body: B, requires: Requires): string {
  return canonicalSha256({
    fixed: spec.fixed(body),
    upstream: Object.fromEntries(
      anchorRoles(spec, requires).map(role => {
        const upstream = requires[role];
        requireValue(upstream, `a ${kindNames[spec.kind]} anchor needs requires.${role}`);
        return [role, identity(upstream)];
      }),
    ),
  });
}

function body(value: Json): Json {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !envelopeFields.includes(key)));
}

export function parseDependency(value: unknown, environment: string, what: string): Dependency {
  const upstream = record(value, what);
  requireValue((unitKinds as unknown[]).includes(upstream.kind), `${what} names an unknown unit kind`);
  const kind = upstream.kind as UnitKind;
  const { ref, id } = parseRevisionRef(upstream.ref, environment, kind, `${what}.ref`);
  requireValue(upstream.id === id, `${what}.ref is not a revision of ${String(upstream.id)}`);
  requireValue(upstream.pin === 'exact' || upstream.pin === 'identity', `${what}.pin must be exact or identity`);
  const anchor = stringField(upstream.anchorSha256, `${what}.anchorSha256`, hex64);
  return { kind, id, anchorSha256: anchor, pin: upstream.pin, ref };
}

function parseRequires(value: unknown, environment: string): Requires {
  return Object.fromEntries(
    Object.entries(record(value, 'requires')).map(([role, item]) => [
      role,
      parseDependency(item, environment, `requires.${role}`),
    ]),
  );
}

export function parseRecord<B>(
  spec: UnitSpec<B>,
  value: unknown,
  environment: string,
  ref?: CatalogRef,
): UnitRecord<B> {
  const name = kindNames[spec.kind];
  const r = record(value, `${name} record`);
  requireValue(r.kind === spec.kind, `not a ${name} record`);
  requireValue(r.environment === environment, `${name} record belongs to another environment`);
  const id = parseUnitId(spec.kind, r.id);
  const stage = stringField(r.stage, `${id} stage`);
  requireValue(spec.stages.includes(stage), `${id} has stage ${stage}, not ${spec.stages.join(' or ')}`);
  if (ref) {
    requireValue(
      ref.path === catalogPath(environment, `${unitDirectory(spec.kind, id)}/${ref.sha256}.json`),
      `${id} revision path disagrees with its content`,
    );
  }
  let previous: CatalogRef | null = null;
  if (r.previous !== null) {
    const parsed = parseRevisionRef(r.previous, environment, spec.kind, `${id} previous`);
    requireValue(parsed.id === id, `${id} previous names another unit`);
    previous = parsed.ref;
  }
  const requires = parseRequires(r.requires, environment);
  const parsed = spec.parseBody(r, { kind: spec.kind, id, environment, stage, previous, requires });
  const anchor = stringField(r.anchorSha256, `${id} anchorSha256`, hex64);
  requireValue(anchor === anchorSha256(spec, parsed, requires), `${id} anchorSha256 differs from its fixed values`);
  return {
    kind: spec.kind,
    id,
    environment,
    stage,
    anchorSha256: anchor,
    previous,
    requires,
    ...body(r),
    ...body(parsed as unknown as Json),
  } as unknown as UnitRecord<B>;
}

export function readRecord<B>(store: Store, spec: UnitSpec<B>, value: unknown): UnitRecord<B> {
  const { ref } = parseRevisionRef(value, store.environment, spec.kind);
  return parseRecord(spec, store.fetch(ref), store.environment, ref);
}

export function readRequired<B>(store: Store, spec: UnitSpec<B>, requires: Requires, role: string): UnitRecord<B> {
  const upstream = requires[role];
  requireValue(upstream?.kind === spec.kind, `requires.${role} is not a ${kindNames[spec.kind]}`);
  const value = readRecord(store, spec, upstream.ref);
  requireValue(sameIdentity(value, upstream), `requires.${role} recorded another identity than ${value.id} has`);
  return value;
}

export type Current<B> = CatalogPointer & { record: UnitRecord<B> };

export function readCurrent<B>(store: Store, spec: UnitSpec<B>, id: string): Current<B> | undefined {
  const pointer = store.pointer(unitDirectory(spec.kind, id));
  if (!pointer) return undefined;
  const value = readRecord(store, spec, pointer.ref);
  requireValue(value.id === id, `${id} current pointer names another unit`);
  return { ...pointer, record: value };
}

export function requireCurrentRevision<B>(
  store: Store,
  spec: UnitSpec<B>,
  id: string,
  ref: CatalogRef,
  message: string,
): void {
  requireValue(sameRef(readCurrent(store, spec, id)?.ref, ref), message);
}

export function requireAnchor<B>(
  spec: UnitSpec<B>,
  current: Current<B> | undefined,
  candidate: B,
  requires: Requires,
): void {
  if (!current || anchorSha256(spec, candidate, requires) === current.record.anchorSha256) return;
  const before = spec.fixed(current.record);
  const after = spec.fixed(candidate);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    key => !same(before[key], after[key]),
  );
  for (const role of new Set([...anchorRoles(spec, current.record.requires), ...anchorRoles(spec, requires)])) {
    if (!sameIdentity(current.record.requires[role], requires[role])) changed.push(role);
  }
  throw new Error(
    `${changed.join(', ') || 'the anchor'} ${changed.length > 1 ? 'are' : 'is'} fixed for ` +
      `${current.record.id}; a new value needs a new ${kindNames[spec.kind]} ID`,
  );
}

export function buildRecord<B>(
  spec: UnitSpec<B>,
  environment: string,
  id: string,
  candidate: Candidate<B>,
  previous: CatalogRef | null,
): Json {
  const value = {
    kind: spec.kind,
    id,
    environment,
    stage: candidate.stage,
    anchorSha256: anchorSha256(spec, candidate, candidate.requires),
    previous,
    requires: candidate.requires,
    ...body(candidate),
  };
  parseRecord(spec, value, environment);
  return value;
}

export type RevisionOptions<B> = {
  expected?: CatalogRef | null;
  carry?: (current: Current<B>, candidate: Candidate<B>) => Candidate<B>;
};

export function planRevision<B>(
  store: Store,
  spec: UnitSpec<B>,
  id: string,
  candidate: Candidate<B>,
  options: RevisionOptions<B> = {},
): { current?: Current<B>; value?: Json } {
  const current = readCurrent(store, spec, id);
  if (options.expected !== undefined) {
    requireValue(sameRef(current?.ref, options.expected), `${id} moved since preparation`);
  }
  requireAnchor(spec, current, candidate, candidate.requires);
  if (!current) return { value: buildRecord(spec, store.environment, id, candidate, null) };
  const next = options.carry ? options.carry(current, candidate) : candidate;
  if (
    next.stage === current.record.stage &&
    same(next.requires, current.record.requires) &&
    same(spec.facts(body(next) as unknown as B), spec.facts(body(current.record) as unknown as B))
  ) {
    return { current };
  }
  return { current, value: buildRecord(spec, store.environment, id, next, current.ref) };
}

export function unchangedRevision<B>(
  store: Store,
  spec: UnitSpec<B>,
  id: string,
  candidate: Candidate<B>,
  options: RevisionOptions<B> = {},
): CatalogRef | undefined {
  const { current, value } = planRevision(store, spec, id, candidate, options);
  return value ? undefined : current!.ref;
}

export function publishRevision<B>(
  store: Store,
  spec: UnitSpec<B>,
  id: string,
  candidate: Candidate<B>,
  options: RevisionOptions<B> = {},
): { ref: CatalogRef; record: UnitRecord<B>; published: boolean } {
  const { current, value } = planRevision(store, spec, id, candidate, options);
  if (!value) return { ref: current!.ref, record: current!.record, published: false };
  const directory = unitDirectory(spec.kind, id);
  const ref = store.publish(directory, value);
  store.movePointer(directory, ref, current);
  return { ref, record: readRecord(store, spec, ref), published: true };
}
