// Resolve deployment parameters and secrets declared by the env.json manifests of zk.money's Oxide periphery: the root's
// (iac/oxide-periphery/env.json) and its relayer and resolver modules' (iac/modules/oxide-periphery/*/env.json).
// Variables and environment secrets are SSM parameters under the environment's deploy prefix, a fact is a Terraform output
// on the tier's facts bus, and a unit secret is in the Secrets Manager container that the unit's module creates.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { parseJson, record, repoRoot, stringField } from './commands.js';
import { playgroundPeriphery } from './periphery_context.js';
import { deployTarget, targetDocument, targetPath } from './targets.js';
import { maxUnitIdLength, unitIdPattern } from './unit_id.js';

export type Section = 'vars' | 'secrets';
export type Entry = {
  name: string;
  unit: string;
  section: Section;
  // `l2` values belong to one L2, keyed by its rollup version, and usually fall back to an environment value.
  scope?: 'environment' | 'unit' | 'l2';
  ref?: string;
  default?: string;
  fields?: string[] | Record<string, string>;
  secretName?: string;
  managedBy?: string;
  kind?: string;
  fact?: string;
  value?: string;
  username?: string;
  optional?: boolean;
  requiredWhen?: string;
};
type Manifest = {
  schemaVersion: number;
  vars: Record<string, Omit<Entry, 'name' | 'unit' | 'section'>>;
  secrets: Record<string, Omit<Entry, 'name' | 'unit' | 'section'>>;
};
type Account = { accountId: string; region: string };
export type LoadedValue = { value: string; secret: boolean; path: string };

export const unitKinds: Record<string, string> = { relayer: 'relayer', operator: 'resolver' };
const prefixes = { relayer: 'rly-', operator: 'rop-' };
export const manifestFiles: Record<string, string> = {
  root: 'iac/oxide-periphery/env.json',
  relayer: 'iac/modules/oxide-periphery/relayer/env.json',
  resolver: 'iac/modules/oxide-periphery/resolver/env.json',
};
export const manifests = Object.fromEntries(
  Object.entries(manifestFiles).map(([unit, file]) => [
    unit,
    JSON.parse(readFileSync(path.join(repoRoot, file), 'utf8')) as Manifest,
  ]),
) as Record<string, Manifest>;
export const entries: Entry[] = [];
const byName = new Map<string, { entry: Entry; field?: string }>();
for (const [unit, manifest] of Object.entries(manifests)) {
  if (manifest.schemaVersion !== 2 || !manifest.vars || !manifest.secrets) {
    throw new Error(`${manifestFiles[unit]} must use env schema v2`);
  }
  for (const section of ['vars', 'secrets'] as const) {
    for (const [name, definition] of Object.entries(manifest[section])) {
      const entry: Entry = { ...definition, name, unit, section };
      entries.push(entry);
      const aliases: [string, string | undefined][] = [
        [name, undefined],
        ...Object.entries(definition.fields && !Array.isArray(definition.fields) ? definition.fields : {}),
      ];
      for (const [alias, field] of aliases) {
        if (byName.has(alias)) throw new Error(`Duplicate deployment input: ${alias}`);
        byName.set(alias, { entry, field });
      }
    }
  }
}
for (const entry of entries) {
  if (entry.ref && (!byName.has(entry.ref) || byName.get(entry.ref)!.entry.section !== entry.section)) {
    throw new Error(`Invalid reference for ${entry.name}: ${entry.ref}`);
  }
  if (entry.default && (!byName.has(entry.default) || byName.get(entry.default)!.entry.section !== entry.section)) {
    throw new Error(`Invalid default for ${entry.name}: ${entry.default}`);
  }
  if (!entry.ref && !['environment', 'unit', 'l2'].includes(entry.scope ?? '')) {
    throw new Error(`Invalid scope for ${entry.name}`);
  }
  if (entry.fact && (entry.section !== 'vars' || entry.scope !== 'environment' || entry.managedBy !== 'terraform')) {
    throw new Error(`Invalid fact for ${entry.name}`);
  }
}

export function entryFor(name: string): Entry {
  const found = byName.get(name);
  if (!found) throw new Error(`Unknown deployment input: ${name}`);
  return found.entry;
}

function fieldFor(name: string): string | undefined {
  return byName.get(name)?.field;
}

// The AWS account and region of the target that deploys the environment (targets/<target>.json).
export function environmentFacts(environment: string | undefined): Account {
  if (!/^[a-z][a-z0-9-]*$/.test(environment ?? '')) {
    throw new Error('Set TARGET_ENVIRONMENT to the deployment environment');
  }
  const playground = playgroundPeriphery(environment);
  if (playground) return playground.destination;
  const target = targetDocument(environment!);
  if (!target) throw new Error(`targets/ has no target for ${environment}`);
  return { accountId: target.awsAccountId as string, region: target.awsRegion as string };
}

// The SSM root of the environment's target (targets/<target>.json).
export function environmentSsmRoot(environment: string): string {
  environmentFacts(environment);
  const root = targetPath(environment, 'ssmPath');
  if (!/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(root)) throw new Error(`Invalid SSM root for ${environment}`);
  return root;
}

export function environmentPrefix(environment: string): string {
  return `${environmentSsmRoot(environment)}/deploy`;
}

// A Terraform output of the target's iac/oxide-periphery root, which ssm-facts.tf publishes as an SSM String.
export function factPath(environment: string, fact: string): string {
  return `${targetPath(environment, 'factsPath')}/${fact}`;
}

// Variables and environment secrets are SSM parameters; unit secrets are in Secrets Manager.
export function inParameterStore(entry: Entry): boolean {
  return entry.section === 'vars' || entry.scope !== 'unit';
}

export function checkUnitId(unitId: string | undefined): string | undefined {
  if (!unitId) return undefined;
  if (!unitIdPattern.test(unitId) || unitId.length > maxUnitIdLength) throw new Error(`Invalid UNIT_ID: ${unitId}`);
  return unitId;
}

export function unitKind(unitId: string, explicitKind?: string): string {
  if (explicitKind) {
    if (!Object.hasOwn(unitKinds, explicitKind)) throw new Error(`Unknown unit kind: ${explicitKind}`);
    return explicitKind;
  }
  const kind = Object.entries(prefixes).find(([, prefix]) => unitId.startsWith(prefix))?.[0];
  if (!kind) throw new Error(`Pass --kind ${Object.keys(prefixes).join('|')} for custom unit ID ${unitId}`);
  return kind;
}

export function checkRollupVersion(rollupVersion: string | undefined): string | undefined {
  if (!rollupVersion) return undefined;
  if (!/^(0|[1-9][0-9]*)$/.test(rollupVersion)) throw new Error(`Invalid ROLLUP_VERSION: ${rollupVersion}`);
  return rollupVersion;
}

export function parameterPath(environment: string, unitId: string | undefined, name: string, l2?: string): string {
  const entry = entryFor(name);
  if (entry.ref) return parameterPath(environment, unitId, entry.ref, l2);
  if (entry.fact) return factPath(environment, entry.fact);
  const prefix = environmentPrefix(environment);
  if (entry.scope === 'unit') {
    if (!unitId) throw new Error(`${name} needs UNIT_ID`);
    return `${prefix}/${unitId}/${entry.name}`;
  }
  if (entry.scope === 'l2') {
    if (!l2) throw new Error(`${name} needs ROLLUP_VERSION`);
    return `${prefix}/l2/${checkRollupVersion(l2)}/${entry.name}`;
  }
  return `${prefix}/${entry.name}`;
}

export function secretName(environment: string, unitId: string | undefined, name: string): string {
  const entry = entryFor(name);
  if (entry.ref) return secretName(environment, unitId, entry.ref);
  if (entry.section !== 'secrets' || inParameterStore(entry)) throw new Error(`${name} is not a unit secret`);
  environmentFacts(environment);
  if (!unitId) throw new Error(`${name} needs UNIT_ID`);
  return `zkmoney-${entry.unit}-${deployTarget(environment).target}-${unitId}/${entry.secretName}`;
}

export function aws<T = Record<string, unknown>>(environment: string, args: string[]): T {
  return JSON.parse(
    execFileSync(
      'aws',
      [...args, '--region', environmentFacts(environment).region, '--output', 'json', '--no-cli-pager'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ),
  ) as T;
}

export function awsOrMissing<T = Record<string, unknown>>(environment: string, args: string[]): T | undefined {
  try {
    return aws<T>(environment, args);
  } catch (error) {
    if (/ParameterNotFound|ResourceNotFoundException/.test(String((error as { stderr?: unknown }).stderr)))
      return undefined;
    throw error;
  }
}

// The tier's config-service bucket, which serves the app manifest.
export function manifestBucket(environment: string): string {
  if (playgroundPeriphery(environment)) {
    return stringField(playgroundFoundation(environment).manifest_bucket, 'playground foundation manifest bucket',
      /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/);
  }
  const name = `${targetPath(environment, 'ssmPrefix')}/facts/config-service/bucket`;
  const value = aws<{ Parameter: { Value: string } }>(environment, ['ssm', 'get-parameter', '--name', name]).Parameter
    .Value;
  if (!value || value === 'NONE') throw new Error(`${name} names no bucket`);
  return value;
}

export function playgroundFoundation(environment: string): Record<string, unknown> {
  checkAccount(environment);
  const parameter = aws<{ Parameter: { Value: string } }>(environment, [
    'ssm', 'get-parameter', '--name', '/obsidion/plyg/facts/foundation',
  ]);
  return record(parseJson(parameter.Parameter.Value, 'playground foundation'), 'playground foundation');
}

export function checkAccount(environment: string): void {
  const expected = environmentFacts(environment).accountId;
  const actual = aws<{ Account: string }>(environment, ['sts', 'get-caller-identity']).Account;
  if (actual !== expected)
    throw new Error(`AWS credentials point to account ${actual}, expected ${expected} for ${environment}`);
}

function readOwned(
  environment: string,
  unitId: string | undefined,
  entry: Entry,
  field?: string,
  l2?: string,
): LoadedValue | undefined {
  let value: unknown;
  let location: string;
  if (inParameterStore(entry)) {
    location = parameterPath(environment, unitId, entry.name, l2);
    const type = entry.section === 'vars' ? 'String' : 'SecureString';
    const parameter = awsOrMissing<{ Parameter?: { Type?: string; Value?: string } }>(environment, [
      'ssm',
      'get-parameter',
      '--name',
      location,
      ...(entry.section === 'secrets' ? ['--with-decryption'] : []),
    ])?.Parameter;
    if (!parameter) return undefined;
    if (parameter.Type !== type) throw new Error(`${location} must be an SSM ${type}`);
    value = parameter.Value;
  } else {
    location = secretName(environment, unitId, entry.name);
    const secret = awsOrMissing<{ SecretString?: string }>(environment, [
      'secretsmanager',
      'get-secret-value',
      '--secret-id',
      location,
    ]);
    if (!secret) return undefined;
    if (typeof secret.SecretString !== 'string') throw new Error(`${location} has no SecretString`);
    value = secret.SecretString;
  }
  if (entry.section === 'secrets' && field) {
    try {
      value = (JSON.parse(value as string) as Record<string, unknown>)[field];
    } catch {
      throw new Error(`${location} is not valid JSON`);
    }
    if (typeof value !== 'string' || !value) throw new Error(`${location} has no ${field} field`);
  }
  if (typeof value !== 'string' || !value || value.startsWith('REPLACE_')) {
    throw new Error(`${location} has an empty or placeholder value`);
  }
  return { value, secret: entry.section === 'secrets', path: location };
}

function readEntry(
  environment: string,
  unitId: string | undefined,
  name: string,
  field?: string,
  seen = new Set<string>(),
  l2?: string,
): LoadedValue | undefined {
  if (seen.has(name)) throw new Error(`Circular deployment input reference: ${name}`);
  seen.add(name);
  const entry = entryFor(name);
  const selectedField = field ?? fieldFor(name);
  if (entry.ref) return readEntry(environment, unitId, entry.ref, selectedField, seen, l2);
  const own = readOwned(environment, unitId, entry, selectedField, l2);
  if (own) return own;
  if (entry.default) return readEntry(environment, unitId, entry.default, selectedField, seen, l2);
  if (entry.optional || entry.requiredWhen) return undefined;
  throw new Error(`Missing deployment input: ${name}`);
}

export function resolve(
  environment: string,
  unitId: string | undefined,
  names: string[],
  l2?: string,
): Map<string, LoadedValue> {
  const values = new Map<string, LoadedValue>();
  for (const name of names) {
    const value = readEntry(environment, unitId, name, undefined, new Set<string>(), l2);
    if (value) values.set(name, value);
  }
  return values;
}
