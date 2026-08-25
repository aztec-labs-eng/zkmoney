#!/usr/bin/env node
// Seed ~/nargo with only the Noir source nargo actually compiles against.
//
// nargo resolves a git dependency by looking for
// $HOME/nargo/<host>/<owner>/<repo>/<tag> and clones only when that directory
// is absent — it does not need .git. Left to itself it full-clones
// aztec-packages (3.3 GB remote, 775 MB on disk, ~4.5 min on a hosted runner)
// to reach 3 MB of aztec-nr. This seeds the same paths from a sparse checkout.
//
// Usage:
//   nargo-seed.mjs key                 # cache key over the declared pins
//   nargo-seed.mjs build [--dest DIR]  # materialise the seed (BFS to fixpoint)
//   nargo-seed.mjs verify [--dest DIR] # fail if a declared pin is unseeded

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { storeFor } from './s3-store.mjs';

const KEY_SCHEMA = 'v1';

// Every tree whose Nargo.toml files pin git dependencies. Kept in step with
// scripts/build_contracts.sh SEARCH_ROOTS plus the libs they reach through.
const MANIFEST_ROOTS = ['packages/contracts', 'vendor/oxide/noir-projects'];

const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
}).trim();

function findManifests(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'target') continue;
      findManifests(p, out);
    } else if (e.name === 'Nargo.toml') {
      out.push(p);
    }
  }
  return out;
}

// Nargo.toml is TOML, but dependency entries are single-line inline tables in
// every manifest we own, so a line scan avoids vendoring a TOML parser.
function parseGitDeps(manifestPath) {
  const deps = [];
  let text;
  try {
    text = readFileSync(manifestPath, 'utf8');
  } catch {
    return deps;
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#') || !line.includes('git')) continue;
    const url = line.match(/git\s*=\s*['"]([^'"]+)['"]/);
    if (!url) continue;
    const tag = line.match(/tag\s*=\s*['"]([^'"]+)['"]/);
    const dir = line.match(/directory\s*=\s*['"]([^'"]+)['"]/);
    deps.push({
      url: url[1].replace(/\/+$/, ''), // nargo normalises a trailing slash...
      tag: tag ? tag[1] : null,
      directory: dir ? dir[1] : '',
    });
  }
  return deps;
}

function parsePathDeps(manifestPath) {
  const out = [];
  const text = readFileSync(manifestPath, 'utf8');
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#') || !line.includes('path')) continue;
    const m = line.match(/path\s*'?\s*=\s*'?"?([^'"]+)['"]/);
    if (m) out.push(m[1]);
  }
  return out;
}

// ...but it does NOT strip a .git suffix: schnorr and schnorr.git are two
// separate cache directories, and both are pinned in this repo.
function cacheDir(dest, { url, tag }) {
  const u = new URL(url);
  const slug = u.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  return path.join(dest, u.host, slug, tag);
}

function declaredDeps() {
  const seen = new Map();
  for (const root of MANIFEST_ROOTS) {
    // An uninitialised vendor/oxide would silently drop its pins from the key
    // and from the seed, so a missing root is fatal rather than empty.
    const manifests = findManifests(path.join(repoRoot, root));
    if (manifests.length === 0) {
      throw new Error(
        `no Nargo.toml under ${root} — is the oxide submodule initialised?`,
      );
    }
    for (const m of manifests) {
      for (const d of parseGitDeps(m)) {
        if (!d.tag) throw new Error(`git dependency without a tag in ${m}: ${d.url}`);
        const k = `${d.url}@${d.tag}:${d.directory}`;
        if (!seen.has(k)) seen.set(k, d);
      }
    }
  }
  return [...seen.values()].sort((a, b) =>
    `${a.url}@${a.tag}:${a.directory}`.localeCompare(`${b.url}@${b.tag}:${b.directory}`),
  );
}

// Keyed on AZTEC_VERSION rather than `nargo --version` so the key is computable
// before the toolchain reaches PATH; nargo ships with the pinned toolchain.
// Transitive deps are reachable only by tag, and every pin here is a tag, so
// the first-order coordinates fully determine the closure. That keeps the key
// computable before anything is cloned.
function seedKey(toolchain) {
  const h = createHash('sha256');
  h.update(`${KEY_SCHEMA}|aztec=${toolchain}|`);
  for (const d of declaredDeps()) h.update(`${d.url}@${d.tag}:${d.directory}|`);
  return `nargo-seed-${KEY_SCHEMA}-${h.digest('hex').slice(0, 32)}`;
}

const git = (args, cwd) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function sparseClone(dest, dep, directories) {
  const target = cacheDir(dest, dep);
  if (existsSync(target)) return { target, cloned: false };
  execFileSync('mkdir', ['-p', path.dirname(target)]);

  const full = directories.length === 0;
  const args = ['clone', '--depth', '1', '--branch', dep.tag];
  if (!full) args.push('--filter=blob:none', '--no-checkout');
  args.push(dep.url, target);
  execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });

  if (!full) {
    // --no-cone, not cone: cone mode also materialises every file sitting at a
    // parent level of an included directory, which in aztec-packages means a
    // 65 MB pinned-build.tar.gz next to noir-protocol-circuits/crates.
    // Widen to a fixpoint: a sparse dir's Nargo.toml can point at a sibling
    // crate that is not itself pinned by us (aztec-nr -> protocol-circuits).
    let wanted = new Set(directories);
    for (let pass = 0; pass < 12; pass++) {
      git(['sparse-checkout', 'set', '--no-cone', ...[...wanted].map((d) => `/${d}/`)], target);
      git(['checkout'], target);
      const before = wanted.size;
      for (const d of [...wanted]) {
        const man = path.join(target, d, 'Nargo.toml');
        if (!existsSync(man)) continue;
        for (const rel of parsePathDeps(man)) {
          wanted.add(path.normalize(path.join(d, rel)));
        }
      }
      if (wanted.size === before) break;
    }
  }
  rmSync(path.join(target, '.git'), { recursive: true, force: true });
  return { target, cloned: true };
}

// The whole seed travels as one object: it is ~11 MB and every pin moves
// together when AZTEC_VERSION does, so per-dependency addressing would buy
// nothing over a single key.
function build(dest, s3) {
  if (s3) {
    const objectName = `${seedKey(process.env.AZTEC_VERSION)}.tar.gz`;
    const tmp = path.join(dest, '..', objectName);
    mkdirSync(path.dirname(tmp), { recursive: true });
    if (s3.get(objectName, tmp)) {
      mkdirSync(dest, { recursive: true });
      execFileSync('tar', ['-xzf', tmp, '-C', dest]);
      rmSync(tmp, { force: true });
      process.stdout.write('seed restored from S3\n');
      verify(dest);
      return 0;
    }
  }

  // directories per repo@tag, so one clone serves every subpath pinned from it
  const byClone = new Map();
  const enqueue = (dep) => {
    const k = `${dep.url}@${dep.tag}`;
    if (!byClone.has(k)) byClone.set(k, { dep, directories: new Set() });
    if (dep.directory) byClone.get(k).directories.add(dep.directory);
  };
  for (const d of declaredDeps()) enqueue(d);

  const done = new Set();
  let cloned = 0;
  // A pinned dependency pins dependencies of its own (noir_rsa -> bignum,
  // noir_bigcurve -> sha1); nargo would fetch those too, so the queue drains
  // rather than iterating a fixed list.
  while (true) {
    const next = [...byClone.keys()].find((k) => !done.has(k));
    if (!next) break;
    done.add(next);
    const { dep, directories } = byClone.get(next);
    const dirs = [...directories];
    const { target, cloned: didClone } = sparseClone(dest, dep, dirs);
    if (didClone) cloned++;
    process.stdout.write(
      `${didClone ? 'seeded ' : 'present'} ${dep.url}@${dep.tag}` +
        `${dirs.length ? ` (${dirs.length} dir${dirs.length > 1 ? 's' : ''})` : ''}\n`,
    );
    const scan = dirs.length ? dirs.map((d) => path.join(target, d)) : [target];
    for (const s of scan) {
      for (const m of findManifests(s)) {
        for (const d of parseGitDeps(m)) {
          if (!d.tag) continue;
          enqueue(d);
        }
      }
    }
  }
  // Publishing is next's job only (trustedOnly), so a pull request that had to
  // build its own seed simply keeps it on the runner.
  if (s3 && s3.pools.write) {
    const objectName = `${seedKey(process.env.AZTEC_VERSION)}.tar.gz`;
    const tmp = path.join(dest, '..', objectName);
    execFileSync('tar', ['-czf', tmp, '-C', dest, '.']);
    if (s3.put(objectName, tmp)) process.stdout.write(`seed published to ${s3.pools.write}\n`);
    rmSync(tmp, { force: true });
  }
  return cloned;
}

function verify(dest) {
  const missing = declaredDeps().filter((d) => {
    const base = cacheDir(dest, d);
    const p = d.directory ? path.join(base, d.directory) : base;
    return !existsSync(path.join(p, 'Nargo.toml'));
  });
  if (missing.length) {
    for (const d of missing) {
      process.stderr.write(`unseeded: ${d.url}@${d.tag}:${d.directory || '/'}\n`);
    }
    process.stderr.write(
      `\n${missing.length} pinned dependency/ies are not in the seed. nargo would ` +
        `clone them in full during the build. Rebuild the seed.\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`seed complete: ${declaredDeps().length} pinned coordinates\n`);
}

function du(dir) {
  if (!existsSync(dir)) return '0';
  return execFileSync('du', ['-sh', dir], { encoding: 'utf8' }).split('\t')[0].trim();
}

const [cmd, ...rest] = process.argv.slice(2);
const destFlag = rest.indexOf('--dest');
const dest = destFlag >= 0 ? path.resolve(rest[destFlag + 1]) : path.join(homedir(), 'nargo');

try {
  if (cmd === 'key') {
    const tc = process.env.AZTEC_VERSION;
    if (!tc) throw new Error('AZTEC_VERSION must be set to key the seed');
    process.stdout.write(`${seedKey(tc)}\n`);
  } else if (cmd === 'build') {
    const n = build(dest, storeFor(process.env, { trustedOnly: true }));
    process.stdout.write(`\n${n} clone(s) into ${dest} — ${du(dest)}\n`);
    verify(dest);
  } else if (cmd === 'verify') {
    verify(dest);
  } else if (cmd === 'deps') {
    process.stdout.write(`${JSON.stringify(declaredDeps(), null, 1)}\n`);
  } else {
    throw new Error('usage: nargo-seed.mjs key|build|verify|deps [--dest DIR]');
  }
} catch (err) {
  process.stderr.write(`::error::nargo-seed ${cmd || ''}: ${err.message}\n`);
  process.exit(1);
}
