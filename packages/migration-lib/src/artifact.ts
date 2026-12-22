import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';

import { commit } from './protocol.js';
import type { RunnerSpawnArgs } from './runner_client.js';
import type { PinnedSource } from './source_list.js';

const execFileAsync = promisify(execFile);

export const ARTIFACT_MANIFEST = 'artifact.json';

export const ARTIFACT_ROOT_PLACEHOLDER = '${ARTIFACT_ROOT}';

const relativePath = z
  .string()
  .regex(/^\.\/[A-Za-z0-9._/-]+$/, 'expected a ./-relative path')
  .refine(p => !p.split('/').includes('..'), 'a path must not leave the artifact');

const artifactManifest = z.strictObject({
  format: z.literal(1),
  oxideCommit: commit,
  aztecVersion: z.string().min(1).max(64),
  protocols: z.array(z.number().int().positive()).min(1),
  platform: z.string().regex(/^[a-z0-9]+-[a-z0-9_]+$/),
  command: z.array(z.union([relativePath, z.string().regex(/^--[a-z0-9-]+(=[A-Za-z0-9._/-]*)?$/)])).min(2),
  env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string().max(4096)),
});

export type ArtifactManifest = z.infer<typeof artifactManifest>;

export function parseArtifactManifest(json: unknown): ArtifactManifest {
  const parsed = artifactManifest.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`The artifact manifest is malformed: ${issues}`);
  }
  return parsed.data;
}

export function currentPlatform(): string {
  return `${process.platform}-${process.arch}`;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function fetchArtifact(
  source: PinnedSource,
  { baseUrl, cacheDir }: { baseUrl: string; cacheDir: string },
) {
  const { file, sha256 } = source.artifact;
  await mkdir(cacheDir, { recursive: true });
  const cached = join(cacheDir, `${sha256}.tar.zst`);
  if (!(await exists(cached))) {
    const url = new URL(file, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
    const partial = `${cached}.${process.pid}.partial`;
    if (url.protocol === 'file:') {
      await pipeline(createReadStream(fileURLToPath(url)), createWriteStream(partial));
    } else if (url.protocol === 'http:' || url.protocol === 'https:') {
      const response = await fetch(url);
      if (!response.ok || !response.body) {
        throw new Error(`Source ${source.id}: fetching ${url} failed with HTTP ${response.status}`);
      }
      await pipeline(Readable.fromWeb(response.body as NodeReadableStream), createWriteStream(partial));
    } else {
      throw new Error(`Source ${source.id}: the artifact URL ${url} has an unsupported scheme`);
    }
    await rename(partial, cached);
  }
  const actual = await sha256File(cached);
  if (actual !== sha256) {
    await rm(cached, { force: true });
    throw new Error(`Source ${source.id}: artifact ${file} has digest ${actual}, but the source list pins ${sha256}`);
  }
  return cached;
}

export interface UnpackedArtifact {
  root: string;
  manifest: ArtifactManifest;
}

export async function unpackArtifact(
  source: PinnedSource,
  archive: string,
  { cacheDir }: { cacheDir: string },
): Promise<UnpackedArtifact> {
  const root = join(cacheDir, source.artifact.sha256);
  const marker = join(root, '.unpacked');
  if (!(await exists(marker))) {
    await mkdir(cacheDir, { recursive: true });
    const staging = await mkdtemp(`${root}.staging-`);
    await execFileAsync('tar', ['--zstd', '-xf', archive, '-C', staging], { maxBuffer: 64 * 1024 * 1024 });
    await writeFile(join(staging, '.unpacked'), `${source.artifact.sha256}\n`);
    await rename(staging, root).catch(async (err: unknown) => {
      if (!(await exists(marker))) {
        throw err;
      }
      await rm(staging, { recursive: true, force: true });
    });
  }
  const manifest = parseArtifactManifest(JSON.parse(await readFile(join(root, ARTIFACT_MANIFEST), 'utf8')));
  const mismatch = (what: string, inArtifact: unknown, inList: unknown) =>
    new Error(
      `Source ${source.id}: the artifact was built for ${what} ${inArtifact}, but the source list names ${inList}`,
    );
  if (manifest.oxideCommit !== source.oxideCommit) {
    throw mismatch('commit', manifest.oxideCommit, source.oxideCommit);
  }
  if (manifest.aztecVersion !== source.aztecVersion) {
    throw mismatch('Aztec', manifest.aztecVersion, source.aztecVersion);
  }
  if (!manifest.protocols.includes(source.protocol)) {
    throw mismatch('protocols', manifest.protocols.join(','), source.protocol);
  }
  if (manifest.platform !== currentPlatform()) {
    throw mismatch('platform', manifest.platform, currentPlatform());
  }
  return { root, manifest };
}

export function runnerSpawnArgs(
  artifact: UnpackedArtifact,
  { label, logFile, homeDir }: { label: string; logFile: string; homeDir: string },
): RunnerSpawnArgs {
  const resolve = (value: string) => value.split(ARTIFACT_ROOT_PLACEHOLDER).join(artifact.root);
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    HOME: homeDir,
    TMPDIR: homeDir,
    LANG: 'C.UTF-8',
  };
  for (const [name, value] of Object.entries(artifact.manifest.env)) {
    env[name] = resolve(value);
  }
  const command = artifact.manifest.command.map(part => (part.startsWith('./') ? join(artifact.root, part) : part));
  return { command, cwd: artifact.root, env, logFile, label };
}
