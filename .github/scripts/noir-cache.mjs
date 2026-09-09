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
import path from 'node:path';

const KEY_SCHEMA = 'v2';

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

// build_contracts.sh's DEFAULT_EXCLUDE_CONTRACTS: an untargeted build never compiles these, so
// inventorying them would miss on every restore and hold all-hit false forever.
const NEVER_BUILT = new Set(['obsidion_fpc', 'app_attest_chain']);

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
  const pkgs = findPackages().filter(
    (p) => ['contract', 'bin'].includes(packageType(p)) && !NEVER_BUILT.has(path.basename(p)),
  );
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

// Retired contract versions compiled by scripts/build_vendored_artifacts.mjs: one object per
// entry of versions.json, keyed on its immutable coordinates plus the two scripts that turn
// them into an artifact. Their output dirs sit under target/ like any other package's.
const VERSIONS_JSON = 'packages/contracts/src/artifacts/vendored/versions.json';

function vendoredInventory(aztecVersion, buildScriptDigest) {
  const versionsPath = path.join(repoRoot, VERSIONS_JSON);
  if (!existsSync(versionsPath)) return [];
  const vendoredDigest = fileDigest(path.join(repoRoot, 'scripts/build_vendored_artifacts.mjs'));
  return JSON.parse(readFileSync(versionsPath, 'utf8')).map((e) => {
    const h = createHash('sha256');
    h.update(`${KEY_SCHEMA}|aztec=${aztecVersion}|build=${buildScriptDigest}|vendored=${vendoredDigest}|`);
    h.update(`${e.source.submodule}@${e.source.sha}:${e.source.package}|`);
    h.update(`toolchain=${e.aztecVersion}|flags=${(e.compileFlags ?? []).join(' ')}|class=${e.classId}|`);
    return {
      dir: VERSIONS_JSON,
      name: `vendored-${path.basename(e.source.package)}-${e.source.sha.slice(0, 8)}`,
      key: h.digest('hex').slice(0, 32),
    };
  });
}

function inventory() {
  const aztecVersion = process.env.AZTEC_VERSION;
  if (!aztecVersion) throw new Error('AZTEC_VERSION must be set');
  const transformDigest = fileDigest(path.join(repoRoot, 'scripts/transform-artifact.js'));
  const buildScriptDigest = fileDigest(path.join(repoRoot, 'scripts/build_contracts.sh'));
  return [
    ...compilablePackages().map((p) => ({
      dir: path.relative(repoRoot, p),
      name: path.basename(p),
      key: keyFor(p, aztecVersion, transformDigest, buildScriptDigest),
    })),
    ...vendoredInventory(aztecVersion, buildScriptDigest),
  ];
}

const objectPath = (store, e) => path.join(store, `${e.name}-${e.key}.tar.gz`);
const targetDir = (e) => path.join(repoRoot, ARTIFACT_TARGET, e.name);

function emit(name, value) {
  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `${name}=${value}\n`);
  else process.stdout.write(`${name}=${value}\n`);
}

function restore(store) {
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

function save(store) {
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
    // mid-tar must not leave a truncated archive that later reads as a hit.
    const tmp = `${obj}.partial`;
    execFileSync('tar', ['-czf', tmp, '-C', dir, '.']);
    execFileSync('mv', [tmp, obj]);
    wrote += 1;
    process.stdout.write(`saved ${e.name} ${e.key.slice(0, 12)}\n`);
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
  process.stdout.write(`\n${wrote} written, ${pruned} pruned, store ${size}\n`);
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
    save(store);
  } else if (cmd === 'store-key') {
    process.stdout.write(`${storeKey()}\n`);
  } else {
    throw new Error('usage: noir-cache.mjs keys|restore|save|store-key [--store DIR]');
  }
} catch (err) {
  process.stderr.write(`::error::noir-cache ${cmd || ''}: ${err.message}\n`);
  process.exit(1);
}
