#!/usr/bin/env node
// Content-addressed cache for compiled Noir packages, one object per package.
//
// The single `contract-artifacts-<version>-hashFiles(**/*.nr)` key rebuilds all
// sixteen packages whenever any one .nr changes. Each package here is keyed on
// its own transitive source closure instead — its Nargo.toml and src/**/*.nr
// plus the same for every local `path` dependency — so touching one contract
// recompiles one contract. Git dependencies are tag-pinned and therefore
// immutable, so their coordinate is hashed rather than their content.
//
// Usage:
//   noir-cache.mjs keys                     # per-package keys, one per line
//   noir-cache.mjs restore [--store DIR]    # unpack hits, emit GITHUB_OUTPUT
//   noir-cache.mjs save    [--store DIR] [--no-prune]   # pack this commit's set, prune
//   noir-cache.mjs store-key                # aggregate key for actions/cache

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import {
  closure, compilablePackages as noirPackages, compileFlags, packageType, repoRoot, sourceDigest,
} from '../../packages/contracts/scripts/noir-source.mjs';
import {
  extract, readPins, sourceKey, toolchainDrift,
} from '../../packages/contracts/scripts/pinned-contracts.mjs';

const KEY_SCHEMA = 'v2';

const ARTIFACT_TARGET = 'packages/contracts/src/artifacts/target';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const fileDigest = (p) => sha(readFileSync(p));

// Pinned packages are extracted, never compiled, so they get no cache key.
function compilablePackages() {
  const pinned = new Set(Object.values(readPins()).map((p) => path.join(repoRoot, p.dir)));
  return noirPackages().filter((p) => !pinned.has(p));
}

function keyFor(pkgdir, aztecVersion, transformDigest, buildScriptDigest) {
  const { pkgs, gits } = closure(pkgdir);
  const name = path.basename(pkgdir);
  const type = packageType(pkgdir);
  const h = createHash('sha256');
  h.update(`${KEY_SCHEMA}|aztec=${aztecVersion}|`);
  // build_contracts.sh drives both the contract and the circuit compile — its
  // flags, its search roots, its skip list — so it belongs in every key.
  h.update(`build=${buildScriptDigest}|`);
  h.update(`flags=${compileFlags(name)}|type=${type}|`);
  // codegen + transform-artifact.cjs shape the .ts that codegen.sh regenerates
  // from this target/, so a change to either must rotate contract keys.
  if (type === 'contract') h.update(`transform=${transformDigest}|`);
  for (const d of pkgs) h.update(`${path.relative(repoRoot, d)}=${sourceDigest(d)}|`);
  for (const g of gits) h.update(`git:${g}|`);
  return h.digest('hex').slice(0, 32);
}

function inventory() {
  const aztecVersion = process.env.AZTEC_VERSION;
  if (!aztecVersion) throw new Error('AZTEC_VERSION must be set');
  const transformDigest = fileDigest(path.join(repoRoot, 'packages/contracts/scripts/transform-artifact.cjs'));
  const buildScriptDigest = fileDigest(path.join(repoRoot, 'packages/contracts/scripts/build_contracts.sh'));
  return compilablePackages().map((p) => ({
    dir: path.relative(repoRoot, p),
    name: path.basename(p),
    key: keyFor(p, aztecVersion, transformDigest, buildScriptDigest),
  }));
}

const objectPath = (store, e) => path.join(store, `${e.name}-${e.key}.tar.gz`);
const targetDir = (e) => path.join(repoRoot, ARTIFACT_TARGET, e.name);

function emit(name, value) {
  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `${name}=${value}\n`);
  else process.stdout.write(`${name}=${value}\n`);
}

function restore(store) {
  process.stdout.write(`extracted pinned ${extract().join(', ')}\n`);
  for (const note of toolchainDrift()) process.stdout.write(`notice: ${note}\n`);
  const items = inventory();
  const hits = [];
  const misses = [];
  for (const e of items) {
    const obj = objectPath(store, e);
    if (!existsSync(obj)) {
      misses.push(e);
      continue;
    }
    mkdirSync(targetDir(e), { recursive: true });
    execFileSync('tar', ['-xzf', obj, '-C', targetDir(e)]);
    hits.push(e);
  }
  for (const e of items) {
    process.stdout.write(`${hits.includes(e) ? 'hit ' : 'MISS'} ${e.name} ${e.key.slice(0, 12)}\n`);
  }
  process.stdout.write(`\n${hits.length}/${items.length} restored, ${misses.length} to compile\n`);

  emit('all-hit', misses.length === 0 ? 'true' : 'false');
  emit('hit-count', String(hits.length));
  emit('miss-count', String(misses.length));
  // build_contracts.sh has no "build only these" flag, so the cached packages are
  // passed to its -e exclusion instead.
  emit('exclude-args', hits.length ? `-e ${hits.map((e) => e.name).join(' ')}` : '');

  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    appendFileSync(
      summary,
      `### Noir package cache\n\n${hits.length}/${items.length} restored`
        + `${misses.length ? `; compiling ${misses.map((e) => e.name).join(', ')}` : ''}\n`,
    );
  }
}

function save(store, prune) {
  const items = inventory();
  mkdirSync(store, { recursive: true });
  let wrote = 0;
  for (const e of items) {
    const obj = objectPath(store, e);
    if (existsSync(obj)) continue;
    const dir = targetDir(e);
    if (!existsSync(dir) || readdirSync(dir).length === 0) {
      process.stdout.write(`skip ${e.name} (no target/ produced)\n`);
      continue;
    }
    // Objects are immutable per key, so write via a temp name: a job cancelled
    // mid-tar must not leave a truncated archive that later reads as a hit. The
    // pid keeps concurrent writers to a shared store off each other's temp file.
    const tmp = `${obj}.${process.pid}.partial`;
    execFileSync('tar', ['-czf', tmp, '-C', dir, '.']);
    execFileSync('mv', [tmp, obj]);
    wrote += 1;
    process.stdout.write(`saved ${e.name} ${e.key.slice(0, 12)}\n`);
  }
  // Prune to this commit's set so the store stays ~16 objects rather than
  // growing without bound across every key any branch has ever produced. A local
  // store shared by worktrees on different branches skips this.
  if (!prune) {
    process.stdout.write(`\n${wrote} written\n`);
    return;
  }
  const keep = new Set(items.map((e) => path.basename(objectPath(store, e))));
  let pruned = 0;
  for (const f of readdirSync(store)) {
    if (keep.has(f)) continue;
    rmSync(path.join(store, f), { force: true });
    pruned += 1;
  }
  const size = execFileSync('du', ['-sh', store], { encoding: 'utf8' }).split('\t')[0].trim();
  process.stdout.write(`\n${wrote} written, ${pruned} pruned, store ${size}\n`);
}

// One aggregate key so actions/cache saves a new store whenever any package
// key moves; the prefix restore-key then serves the newest available store.
function storeKey() {
  const h = createHash('sha256');
  for (const e of inventory()) h.update(`${e.name}=${e.key}|`);
  // A re-pin or an edit to a pinned package's source must also make a stamped artifact set stale.
  for (const [name, pin] of Object.entries(readPins())) {
    h.update(`pin:${name}=${sha(JSON.stringify(pin))}=${sourceKey(pin.dir)}|`);
  }
  return `noir-store-${KEY_SCHEMA}-${h.digest('hex').slice(0, 32)}`;
}

const [cmd, ...rest] = process.argv.slice(2);
const sf = rest.indexOf('--store');
// Inside the checkout on CI, so the cache archive holds workspace-relative paths. Anchored on a
// home directory it records the SAVING runner's $HOME, and a restore onto a runner whose home
// differs — this repo has both /home/runner and /home/ubuntu hosts — fails every mkdir and tar
// exits 2, which actions/cache reports as a plain miss. Every package then recompiles.
const store = sf >= 0
  ? path.resolve(rest[sf + 1])
  : process.env.GITHUB_WORKSPACE
    ? path.join(process.env.GITHUB_WORKSPACE, '.noir-store')
    : path.join(homedir(), '.cache', 'obsidion-noir');

try {
  if (cmd === 'keys') {
    for (const e of inventory()) process.stdout.write(`${e.key}  ${e.dir}\n`);
  } else if (cmd === 'restore') {
    restore(store);
  } else if (cmd === 'save') {
    save(store, !rest.includes('--no-prune'));
  } else if (cmd === 'store-key') {
    process.stdout.write(`${storeKey()}\n`);
  } else {
    throw new Error('usage: noir-cache.mjs keys|restore|save|store-key [--store DIR]');
  }
} catch (err) {
  process.stderr.write(`::error::noir-cache ${cmd || ''}: ${err.message}\n`);
  process.exit(1);
}
