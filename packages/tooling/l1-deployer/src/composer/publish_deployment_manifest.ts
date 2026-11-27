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

// Every public file of zk.money's app manifest is written here, and nothing else writes one. Category files label new
// deployments by version and backfilled history by deployment ID. The environment file lists every deployment that
// has a channel by its deployment ID, for relayers. Nothing writes the environment's `current.json`. Oxide writes the
// bridges files. Schema 5 lists each deployment's
// bridges; a schema 4 file is rewritten in the schema 5 shape, one bridge for each deployment. A republished
// deployment keeps, in `revisions`, the values that each republication overwrote or removed.
export type PublicRelease = Omit<Entry, 'warnings'> & {
  label: string;
  legacySource?: { url: string; sha256: string };
  revisions?: PublicRevision[];
};
// The values that one republication overwrote or removed, in the shape of the entry, with the `updatedAt` and
// `gitSha` of the replaced release. Each changed bridge keeps its `bridgeId`. Added values are not listed.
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

// The environment's public path for a major version; the category files live one level below it.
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

// Warnings describe the catalog entry's checks, not the public deployment configuration. Also remove them from
// stored releases written by older publishers when a release list is updated.
function withoutWarnings<T extends object>(value: T): Omit<T, 'warnings'> {
  const { warnings: _warnings, ...publicValue } = value as T & { warnings?: unknown };
  return publicValue;
}

// The release that replaces `stored`: it keeps the stored revisions, and adds one when the entry overwrites or
// removes a value of the stored release.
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

// The environment file lists each deployment with its Portals, labelled by deployment ID. A bridge that stays in a
// later deployment is listed under both. A deployment that drops a Portal it listed has moved, and is rejected.
// Republishing a deployment replaces its entry and keeps its revisions.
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
  // Accept older arrays, unversioned objects and schema 4, then write the schema 5 envelope.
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
    // Historical entries use their ID and do not advance the release version. This also upgrades older backfills.
    if (stored.legacySource !== undefined) return { ...withoutWarnings(stored), label: id };
    // The original vX label represents the first vX.0.0 release during migration.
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
  // A backfilled release lists an earlier pipeline's Portals; a deployment with its ID would replace them.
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

// The bytes of a public object, or undefined when the bucket has no object at the key.
export function readPublicBytes(bucket: string, key: string, region: string, file: string): Buffer | undefined {
  const result = run(
    'aws',
    ['s3api', 'get-object', '--bucket', bucket, '--key', key, '--region', region, '--output', 'json', '--no-cli-pager', file],
    { allowFailure: true },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    requireValue(/NoSuchKey|Not Found|404/.test(result.stderr), `cannot read ${key}: ${result.stderr}`);
    return undefined;
  }
  return readFileSync(file);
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

// Puts `file` at `key` only if nobody changed the object since `previous` was read, or only if there is none.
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

// The app manifest files of an environment, below its public prefix: the environment file that relayers, the wallet
// and the observer read, and the app list with its current selection.
export const appManifestFiles = ['releases.json', 'apps/releases.json', 'apps/current.json'] as const;

// copy_oxide_manifest ENVIRONMENT MAJOR_VERSION MANIFEST_BUCKET --sha256 FILE=SHA256... [--from DIRECTORY]: the first
// publication of an environment's app manifest. It copies the bytes of each file that Oxide last published, so that
// readers see no change at the switch-over, and checks each against the SHA-256 that the operator read from Oxide's
// file. It reads from Oxide's public site, or from a directory that holds a copy of each file. A file that the bucket
// already holds with the same bytes is left as it is; one with other bytes is refused.
export function copyOxideManifest(args: string[]): void {
  const [environment, majorVersion, bucket, ...flags] = args;
  const expected = new Map<string, string>();
  let from: string | undefined;
  for (let index = 0; index < flags.length; index += 2) {
    const [flag, value] = [flags[index], flags[index + 1]];
    requireValue(value !== undefined && (flag === '--sha256' || flag === '--from'), copyUsage);
    if (flag === '--from') {
      requireValue(from === undefined, copyUsage);
      from = value;
      continue;
    }
    const [file, digest] = value.split('=');
    requireValue(
      (appManifestFiles as readonly string[]).includes(file ?? '') && /^[a-f0-9]{64}$/.test(digest ?? ''),
      `--sha256 takes FILE=SHA256 for a file of ${appManifestFiles.join(', ')}`,
    );
    requireValue(!expected.has(file!), `--sha256 names ${file} twice`);
    expected.set(file!, digest!);
  }
  requireValue(environment && majorVersion && bucket && expected.size === appManifestFiles.length, copyUsage);
  requireValue(majorVersionPattern.test(majorVersion), 'major version must be a positive integer');
  const site = deployEnvironment();
  requireValue(environment === site.name, 'release environment differs from TARGET_ENVIRONMENT');
  const prefix = publicEnvironmentPrefix(majorVersion, environment);
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'zkmoney-manifest-copy-'));
  try {
    // Every file is read and checked before anything is written.
    const files = appManifestFiles.map(file => {
      const source = from ? path.join(from, file) : new URL(file, site.oxide.site).href;
      const bytes = from
        ? readFileSync(source)
        : Buffer.from(run('curl', ['-fsSL', '--max-time', '60', source], { maxBuffer: 64 * 1024 * 1024 }).stdout);
      const digest = createHash('sha256').update(bytes).digest('hex');
      requireValue(digest === expected.get(file), `${source} has SHA-256 ${digest}, not ${expected.get(file)}`);
      parseJson(bytes, source);
      return { file, key: `${prefix}/${file}`, bytes, digest };
    });
    for (const { file, key, bytes, digest } of files) {
      const stored = readPublicBytes(bucket, key, site.region, path.join(temporary, `${digest}-before`));
      if (stored) {
        requireValue(stored.equals(bytes), `s3://${bucket}/${key} already holds other bytes than Oxide's ${file}`);
        console.log(`Unchanged: s3://${bucket}/${key}`);
        continue;
      }
      const copy = path.join(temporary, digest);
      writeFileSync(copy, bytes, { mode: 0o600 });
      putPublic(bucket, key, site.region, copy, undefined);
      requireValue(
        readPublicBytes(bucket, key, site.region, path.join(temporary, `${digest}-check`))?.equals(bytes),
        `public ${file} readback differs`,
      );
      console.log(`Copied: s3://${bucket}/${key} (sha256 ${digest})`);
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

const copyUsage =
  'usage: copy_oxide_manifest ENVIRONMENT MAJOR_VERSION MANIFEST_BUCKET ' +
  appManifestFiles.map(file => `--sha256 ${file}=SHA256`).join(' ') +
  ' [--from DIRECTORY]';

// publish_deployment_manifest DEPLOYMENT_ID MAJOR_VERSION RECORDS_BUCKET MANIFEST_BUCKET ENVIRONMENT [--bump minor|patch]:
// publishes the composed entry of an app deployment from the records bucket to the environment's app manifest in the
// manifest bucket. The environment's first manifest is a copy of Oxide's (copy_oxide_manifest), so this command
// updates a manifest that exists and never starts one.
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
    // Every file is read and its next value computed before anything is written, so a rejected entry changes no
    // file. Each write then succeeds only if nobody changed that file since (ETag) and is read back. S3 replaces
    // each object atomically, but the files are not one transaction.
    const files: { key: string; name: string; before: PublicObject | undefined; value: unknown }[] = [];
    const plan = (key: string, name: string, next: (before: unknown) => unknown) => {
      const before = readPublic(bucket, key, site.region, path.join(temporary, `${name}-before`));
      files.push({ key, name, before, value: next(before?.value) });
    };
    const environmentKey = `${publicEnvironmentPrefix(majorVersion, environment)}/releases.json`;
    // The category files: the release list its clients choose from, and the current selection marker.
    let release: PublicRelease | undefined;
    plan(`${prefix}/releases.json`, 'releases', before => {
      requireValue(before !== undefined, `s3://${bucket}/${prefix}/releases.json is missing; run copy_oxide_manifest first`);
      const result = upsertRelease(before, entry, majorVersion, bump);
      release = result.release;
      return result.releases;
    });
    plan(`${prefix}/current.json`, 'current', () => release);
    // The environment file: every deployment with a channel, for relayers. It has no current marker.
    plan(environmentKey, 'environment releases', before => {
      requireValue(before !== undefined, `s3://${bucket}/${environmentKey} is missing; run copy_oxide_manifest first`);
      return upsertEnvironmentRelease(before, entry).releases;
    });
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
