import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseJson, record, requireValue, run, stringField } from '../lib/commands.js';
import { deployEnvironment } from '../lib/environment.js';
import { parseUnitId } from '../lib/unit_id.js';
import { readCurrent, s3Store } from '../lib/unit_record.js';
import { type DeploymentType, type Entry, entryUnit, hasChannel, isApp, upgradeEntry } from './compose_deployment.js';
import { deletedEntryValues } from './entry_diff.js';

export type PublicRelease = Omit<Entry, 'warnings'> & {
  label: string;
  legacySource?: { url: string; sha256: string };
  revisions?: PublicRevision[];
};
export type PublicRevision = { updatedAt: string; gitSha: string } & Record<string, unknown>;
export type PublicReleases = { schemaVersion: '5'; deployments: PublicRelease[] };
export type ReleaseBump = 'minor' | 'patch';
type PublicObject = { value: unknown; etag: string };

const majorVersionPattern = /^[1-9][0-9]*$/;
const releaseLabelPattern = /^v([1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const categoryByType: Record<DeploymentType, string> = {
  'oxide-bridge': 'bridges',
  'oxide-app': 'apps',
};

export function publicEnvironmentPrefix(majorVersion: string, environment: string): string {
  requireValue(majorVersionPattern.test(majorVersion), 'major version must be a positive integer');
  return `manifest/v${majorVersion}/${environment}`;
}

export function publicReleasePrefix(majorVersion: string, environment: string, type: DeploymentType): string {
  const category = categoryByType[type];
  requireValue(category !== undefined, 'unknown deployment type');
  return `${publicEnvironmentPrefix(majorVersion, environment)}/${category}`;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function byDeploymentId(a: PublicRelease, b: PublicRelease): number {
  return a.deploymentId.localeCompare(b.deploymentId, undefined, { numeric: true });
}

function withoutWarnings<T extends object>(value: T): Omit<T, 'warnings'> {
  const { warnings: _warnings, ...publicValue } = value as T & { warnings?: unknown };
  return publicValue;
}

function nextRelease(stored: PublicRelease | undefined, entry: Entry, label: string): PublicRelease {
  const release = { ...withoutWarnings(entry), label };
  const revisions = [...(stored?.revisions ?? [])];
  if (stored) {
    const deleted = deletedEntryValues(stored, release);
    if (Object.keys(deleted).length) revisions.push({ updatedAt: stored.updatedAt, gitSha: stored.gitSha, ...deleted });
  }
  return { ...release, revisions };
}

function portalsOf(release: { bridges: { portal: string }[] }): string[] {
  return release.bridges.map(bridge => bridge.portal.toLowerCase());
}

function storedSchema(document: Record<string, unknown>, what: string): void {
  requireValue(
    document.schemaVersion === undefined || document.schemaVersion === '4' || document.schemaVersion === '5',
    `${what} has unsupported schemaVersion`,
  );
}

export function upsertEnvironmentRelease(
  value: unknown,
  entry: Entry,
): { releases: PublicReleases; release: PublicRelease } {
  requireValue(
    hasChannel(entry),
    `${entry.deploymentId} has no channel; only deployments with one are listed for relayers`,
  );
  const document = record(value, 'environment releases');
  storedSchema(document, 'environment releases');
  const deployments = document.deployments;
  requireValue(Array.isArray(deployments), 'environment releases.deployments must be an array');
  const releases = deployments.map((item, index) => {
    const stored = upgradeEntry(record(item, `environment releases.deployments[${index}]`)) as unknown as PublicRelease;
    const id = parseUnitId('entry', stored.deploymentId);
    requireValue(
      stored.label === id,
      `environment releases.deployments[${index}] is not labelled by its deployment ID`,
    );
    for (const portal of portalsOf(stored)) stringField(portal, `environment releases.deployments[${index}] Portal`);
    return withoutWarnings(stored);
  });
  const sameLabel = releases.find(stored => stored.deploymentId === entry.deploymentId);
  const dropped = sameLabel ? portalsOf(sameLabel).filter(portal => !portalsOf(entry).includes(portal)) : [];
  requireValue(dropped.length === 0, `${entry.deploymentId} is already listed for Portals ${dropped.join(', ')}`);
  const release = nextRelease(sameLabel, entry, entry.deploymentId);
  const index = releases.findIndex(stored => stored.deploymentId === entry.deploymentId);
  if (index === -1) releases.push(release);
  else releases[index] = release;
  return { releases: { schemaVersion: '5', deployments: releases.sort(byDeploymentId) }, release };
}

export function upsertRelease(
  value: unknown,
  entry: Entry,
  majorVersion: string,
  bump: ReleaseBump = 'patch',
): { releases: PublicReleases; release: PublicRelease } {
  requireValue(majorVersionPattern.test(majorVersion), 'major version must be a positive integer');
  requireValue(bump === 'minor' || bump === 'patch', 'release bump must be minor or patch');
  const document: Record<string, unknown> = Array.isArray(value)
    ? { deployments: value }
    : record(value, 'public releases');
  storedSchema(document, 'public releases');
  const deployments = document.deployments;
  requireValue(Array.isArray(deployments), 'public releases.deployments must be an array');
  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  let latest: { minor: bigint; patch: bigint } | undefined;
  const releases = deployments.map((item, index) => {
    const stored = upgradeEntry(record(item, `public releases.deployments[${index}]`)) as unknown as PublicRelease;
    const id = parseUnitId('entry', stored.deploymentId);
    requireValue(!seenIds.has(id), `public releases has duplicate deployment ${id}`);
    seenIds.add(id);
    if (stored.legacySource !== undefined) return { ...withoutWarnings(stored), label: id };
    const label = stored.label === `v${majorVersion}` ? `v${majorVersion}.0.0` : stored.label;
    const parts = typeof label === 'string' ? releaseLabelPattern.exec(label) : null;
    requireValue(parts && parts[1] === majorVersion, `public releases.deployments[${index}] has invalid label`);
    requireValue(!seenLabels.has(label), `public releases has duplicate label ${label}`);
    seenLabels.add(label);
    const version = { minor: BigInt(parts[2]!), patch: BigInt(parts[3]!) };
    if (!latest || version.minor > latest.minor || (version.minor === latest.minor && version.patch > latest.patch)) {
      latest = version;
    }
    return { ...withoutWarnings(stored), label };
  });
  const index = releases.findIndex(release => release.deploymentId === entry.deploymentId);
  requireValue(
    index === -1 || releases[index]!.legacySource === undefined,
    `${entry.deploymentId} is a backfilled earlier release; give the deployment another ID`,
  );
  let label: string;
  if (index !== -1) label = releases[index]!.label;
  else if (!latest) label = `v${majorVersion}.0.0`;
  else if (bump === 'minor') label = `v${majorVersion}.${latest.minor + 1n}.0`;
  else label = `v${majorVersion}.${latest.minor}.${latest.patch + 1n}`;
  const release = nextRelease(index === -1 ? undefined : releases[index], entry, label);
  if (index === -1) releases.push(release);
  else releases[index] = release;
  return { releases: { schemaVersion: '5', deployments: releases.sort(byDeploymentId) }, release };
}

export function readPublic(bucket: string, key: string, region: string, file: string): PublicObject | undefined {
  const result = run(
    'aws',
    [
      's3api',
      'get-object',
      '--bucket',
      bucket,
      '--key',
      key,
      '--region',
      region,
      '--output',
      'json',
      '--no-cli-pager',
      file,
    ],
    { allowFailure: true },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    requireValue(/NoSuchKey|Not Found|404/.test(result.stderr), `cannot read ${key}: ${result.stderr}`);
    return undefined;
  }
  const response = record(parseJson(result.stdout, `${key} S3 response`), `${key} S3 response`);
  return { value: parseJson(readFileSync(file), key), etag: stringField(response.ETag, `${key} ETag`) };
}

function putPublic(bucket: string, key: string, region: string, file: string, previous: PublicObject | undefined): void {
  const checksum = createHash('sha256').update(readFileSync(file)).digest('base64');
  run('aws', [
    's3api',
    'put-object',
    '--bucket',
    bucket,
    '--key',
    key,
    '--body',
    file,
    '--content-type',
    'application/json',
    '--cache-control',
    'no-cache, max-age=0',
    '--checksum-sha256',
    checksum,
    ...(previous ? ['--if-match', previous.etag] : ['--if-none-match', '*']),
    '--region',
    region,
    '--no-cli-pager',
  ]);
}

export function writePublic(
  bucket: string,
  key: string,
  region: string,
  value: unknown,
  previous: PublicObject | undefined,
  file: string,
): void {
  writeFileSync(file, Buffer.from(`${JSON.stringify(value, null, 2)}\n`), { mode: 0o600 });
  putPublic(bucket, key, region, file, previous);
}

export function publishDeploymentManifest(args: string[]): void {
  const [deploymentId, majorVersion, recordsBucket, bucket, environment, ...extra] = args;
  requireValue(
    deploymentId &&
      majorVersion &&
      recordsBucket &&
      bucket &&
      environment &&
      extra.length <= 2 &&
      (extra.length === 0 || (extra[0] === '--bump' && extra.length === 2)),
    'usage: publish_deployment_manifest DEPLOYMENT_ID MAJOR_VERSION RECORDS_BUCKET MANIFEST_BUCKET ENVIRONMENT ' +
      '[--bump minor|patch]',
  );
  const bump = (extra[1] ?? 'patch') as ReleaseBump;
  requireValue(bump === 'minor' || bump === 'patch', 'release bump must be minor or patch');
  requireValue(majorVersionPattern.test(majorVersion), 'major version must be a positive integer');
  parseUnitId('entry', deploymentId);
  const site = deployEnvironment();
  requireValue(environment === site.name, 'release environment differs from TARGET_ENVIRONMENT');
  const currentEntry = readCurrent(s3Store(recordsBucket, environment), entryUnit, deploymentId);
  requireValue(currentEntry, `${deploymentId} has no composed entry`);
  const entry = currentEntry.record.entry;
  requireValue(isApp(entry), `${deploymentId} is not an app deployment`);
  const prefix = publicReleasePrefix(majorVersion, environment, entry.deploymentType);
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-public-release-'));
  try {
    const files: { key: string; name: string; before: PublicObject | undefined; value: unknown }[] = [];
    const plan = (key: string, name: string, next: (before: unknown) => unknown) => {
      const before = readPublic(bucket, key, site.region, path.join(temporary, `${name}-before`));
      files.push({ key, name, before, value: next(before?.value) });
    };
    const environmentKey = `${publicEnvironmentPrefix(majorVersion, environment)}/releases.json`;
    const empty: PublicReleases = { schemaVersion: '5', deployments: [] };
    let release: PublicRelease | undefined;
    plan(`${prefix}/releases.json`, 'releases', before => {
      const result = upsertRelease(before ?? empty, entry, majorVersion, bump);
      release = result.release;
      return result.releases;
    });
    plan(`${prefix}/current.json`, 'current', () => release);
    plan(environmentKey, 'environment releases', before => upsertEnvironmentRelease(before ?? empty, entry).releases);
    const [releases, , environmentReleases] = files;
    requireValue(
      (releases!.before === undefined) === (environmentReleases!.before === undefined),
      `s3://${bucket}/${prefix}/releases.json and s3://${bucket}/${environmentKey} must both exist or both be missing`,
    );
    for (const { key, name, before, value } of files) {
      const url = `s3://${bucket}/${key}`;
      if (same(before?.value, value)) {
        console.log(`Unchanged: ${url}`);
        continue;
      }
      writePublic(bucket, key, site.region, value, before, path.join(temporary, `${name}-next`));
      requireValue(
        same(readPublic(bucket, key, site.region, path.join(temporary, `${name}-check`))?.value, value),
        `public ${name} readback differs`,
      );
      console.log(`Published: ${url}`);
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
