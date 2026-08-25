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
//   noir-cache.mjs save    [--store DIR]    # pack this commit's set, prune
//   noir-cache.mjs store-key                # aggregate key for actions/cache

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { storeFor } from './s3-store.mjs';
import path from 'node:path';

const KEY_SCHEMA = 'v1';

// Mirrors scripts/build_contracts.sh SEARCH_ROOTS.
const SEARCH_ROOTS = [
  'packages/contracts/contracts',
  'packages/contracts/circuits',
  'vendor/oxide/noir-projects/oxide_token_contract',
  'vendor/oxide/noir-projects/sipa_broadcaster_contract',
];
// ...and the paths its find(1) prunes.
const EXCLUDE_PARTS = ['/node_modules/', '/libs/', '/lib/', '/.git/'];

// build_contracts.sh compiles these two with a non-default inliner setting so the
// bytecode matches the contract class ids oxide deployed; different flags,
// different output, different key. This list mirrors that script, and the
// script's own digest is in every key, so drifting the two rotates the keys
// rather than silently serving artifacts built under the other flags.
const OXIDE_FLAG_PKGS = new Set(['oxide_token_contract', 'sipa_broadcaster_contract']);

const ARTIFACT_TARGET = 'packages/contracts/src/artifacts/target';

const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
}).trim();

const sha = (b) => createHash('sha256').update(b).digest('hex');
const fileDigest = (p) => sha(readFileSync(p));
const manifestOf = (d) => path.join(d, 'Nargo.toml');

function packageType(d) {
  const m = readFileSync(manifestOf(d), 'utf8').match(/^\s*type\s*=\s*"?(\w+)"?/m);
  return m ? m[1] : '';
}

// Dependency entries are single-line inline tables in every manifest we compile,
// so a line scan avoids vendoring a TOML parser.
function declaredDeps(d) {
  const text = readFileSync(manifestOf(d), 'utf8');
  const local = [];
  const git = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    const p = line.match(/path\s*'?\s*=\s*'?"?([^'"]+)['"]/);
    if (p) local.push(path.normalize(path.join(d, p[1])));
    const g = line.match(/git\s*=\s*['"]([^'"]+)['"]/);
    if (g) {
      const t = line.match(/tag\s*=\s*['"]([^'"]+)['"]/);
      const sub = line.match(/directory\s*=\s*['"]([^'"]+)['"]/);
      git.push(`${g[1].replace(/\/+$/, '')}@${t ? t[1] : '?'}:${sub ? sub[1] : ''}`);
    }
  }
  return { local, git };
}

function closure(root) {
  const seen = new Set();
  const gits = new Set();
  const stack = [root];
  while (stack.length) {
    const d = stack.pop();
    if (seen.has(d)) continue;
    if (!existsSync(manifestOf(d))) {
      throw new Error(`missing Nargo.toml for path dependency: ${path.relative(repoRoot, d)}`);
    }
    seen.add(d);
    const { local, git } = declaredDeps(d);
    git.forEach((g) => gits.add(g));
    stack.push(...local);
  }
  return { pkgs: [...seen].sort(), gits: [...gits].sort() };
}

function sourceDigest(pkgdir) {
  const h = createHash('sha256');
  h.update(`M:${fileDigest(manifestOf(pkgdir))}`);
  const src = path.join(pkgdir, 'src');
  const found = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.nr')) found.push(p);
    }
  };
  walk(src);
  for (const f of found.sort()) {
    h.update(`${path.relative(pkgdir, f)}:${fileDigest(f)}`);
  }
  return h.digest('hex');
}

function findPackages() {
  const out = [];
  for (const root of SEARCH_ROOTS) {
    const abs = path.join(repoRoot, root);
    if (!existsSync(abs)) continue;
    if (existsSync(manifestOf(abs))) {
      out.push(abs);
      continue;
    }
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const p = path.join(dir, e.name);
        if (EXCLUDE_PARTS.some((x) => `${p}/`.includes(x))) continue;
        if (existsSync(manifestOf(p))) out.push(p);
        walk(p);
      }
    };
    walk(abs);
  }
  return [...new Set(out)].sort();
}

function compilablePackages() {
  const pkgs = findPackages().filter((p) => ['contract', 'bin'].includes(packageType(p)));
  if (pkgs.length === 0) {
    throw new Error('no compilable Noir packages found — is the oxide submodule initialised?');
  }
  const names = pkgs.map((p) => path.basename(p));
  // build_contracts.sh keys its output directory and its -e matching on the
  // basename, so a collision would silently alias two packages' artifacts.
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  if (dupes.length) throw new Error(`duplicate package basenames: ${[...new Set(dupes)].join(', ')}`);
  return pkgs;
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
  h.update(`flags=${OXIDE_FLAG_PKGS.has(name) ? '--inliner-aggressiveness 0' : ''}|type=${type}|`);
  // codegen + transform-artifact.js shape the .ts that codegen.sh regenerates
  // from this target/, so a change to either must rotate contract keys.
  if (type === 'contract') h.update(`transform=${transformDigest}|`);
  for (const d of pkgs) h.update(`${path.relative(repoRoot, d)}=${sourceDigest(d)}|`);
  for (const g of gits) h.update(`git:${g}|`);
  return h.digest('hex').slice(0, 32);
}

function inventory() {
  const aztecVersion = process.env.AZTEC_VERSION;
  if (!aztecVersion) throw new Error('AZTEC_VERSION must be set');
  const transformDigest = fileDigest(path.join(repoRoot, 'scripts/transform-artifact.js'));
  const buildScriptDigest = fileDigest(path.join(repoRoot, 'scripts/build_contracts.sh'));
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

// Two tiers. The local store is whatever actions/cache restored onto this
// runner — free to read, but branch-scoped and evictable. S3 is the global
// tier: one object per content hash, readable from every branch.
function restore(store, s3) {
  const items = inventory();
  const hits = [];
  const misses = [];
  const from = new Map();
  for (const e of items) {
    const obj = objectPath(store, e);
    let source = null;
    if (existsSync(obj)) {
      source = 'local';
    } else if (s3) {
      mkdirSync(store, { recursive: true });
      const tmp = `${obj}.partial`;
      if (s3.get(path.basename(obj), tmp)) {
        execFileSync('mv', [tmp, obj]);
        source = 's3';
      }
    }
    if (!source) {
      misses.push(e);
      continue;
    }
    // A truncated or corrupt archive is a cache fault, not a build failure:
    // drop the object and let this package compile.
    try {
      mkdirSync(targetDir(e), { recursive: true });
      execFileSync('tar', ['-xzf', obj, '-C', targetDir(e)]);
    } catch {
      process.stderr.write(`::warning::discarding unreadable cache object ${path.basename(obj)}\n`);
      rmSync(obj, { force: true });
      rmSync(targetDir(e), { recursive: true, force: true });
      misses.push(e);
      continue;
    }
    from.set(e.name, source);
    hits.push(e);
  }
  for (const e of items) {
    const tag = from.get(e.name) || 'MISS';
    process.stdout.write(`${tag.padEnd(5)} ${e.name} ${e.key.slice(0, 12)}\n`);
  }
  const viaS3 = [...from.values()].filter((v) => v === 's3').length;
  process.stdout.write(
    `\n${hits.length}/${items.length} restored (${viaS3} from S3), ${misses.length} to compile\n`,
  );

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

function save(store, s3) {
  const items = inventory();
  mkdirSync(store, { recursive: true });
  let wrote = 0;
  let pushed = 0;
  for (const e of items) {
    const obj = objectPath(store, e);
    if (!existsSync(obj)) {
      const dir = targetDir(e);
      if (!existsSync(dir) || readdirSync(dir).length === 0) {
        process.stdout.write(`skip  ${e.name} (no target/ produced)\n`);
        continue;
      }
      // Objects are immutable per key, so write via a temp name: a job cancelled
      // mid-tar must not leave a truncated archive that later reads as a hit.
      const tmp = `${obj}.partial`;
      execFileSync('tar', ['-czf', tmp, '-C', dir, '.']);
      execFileSync('mv', [tmp, obj]);
      wrote += 1;
      process.stdout.write(`saved ${e.name} ${e.key.slice(0, 12)}\n`);
    }
    // Push even a locally-restored object: it may have come from a pool this
    // run can read but has not yet published to.
    if (s3 && s3.put(path.basename(obj), obj)) {
      pushed += 1;
      process.stdout.write(`push  ${e.name} -> ${s3.pools.write}\n`);
    }
  }
  // Prune to this commit's set so the store stays ~16 objects rather than
  // growing without bound across every key any branch has ever produced.
  const keep = new Set(items.map((e) => path.basename(objectPath(store, e))));
  let pruned = 0;
  for (const f of readdirSync(store)) {
    if (keep.has(f)) continue;
    rmSync(path.join(store, f), { force: true });
    pruned += 1;
  }
  const size = execFileSync('du', ['-sh', store], { encoding: 'utf8' }).split('\t')[0].trim();
  process.stdout.write(
    `\n${wrote} written, ${pushed} pushed to S3, ${pruned} pruned, store ${size}\n`,
  );
}

// One aggregate key so actions/cache saves a new store whenever any package
// key moves; the prefix restore-key then serves the newest available store.
function storeKey() {
  const h = createHash('sha256');
  for (const e of inventory()) h.update(`${e.name}=${e.key}|`);
  return `noir-store-${KEY_SCHEMA}-${h.digest('hex').slice(0, 32)}`;
}

const [cmd, ...rest] = process.argv.slice(2);
const sf = rest.indexOf('--store');
const store = sf >= 0
  ? path.resolve(rest[sf + 1])
  : path.join(homedir(), '.cache', 'obsidion-noir');

try {
  if (cmd === 'keys') {
    for (const e of inventory()) process.stdout.write(`${e.key}  ${e.dir}\n`);
  } else if (cmd === 'restore') {
    restore(store, storeFor());
  } else if (cmd === 'save') {
    save(store, storeFor());
  } else if (cmd === 'store-key') {
    process.stdout.write(`${storeKey()}\n`);
  } else {
    throw new Error('usage: noir-cache.mjs keys|restore|save|store-key [--store DIR]');
  }
} catch (err) {
  process.stderr.write(`::error::noir-cache ${cmd || ''}: ${err.message}\n`);
  process.exit(1);
}
