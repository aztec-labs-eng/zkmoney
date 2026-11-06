#!/usr/bin/env node
'use strict';
// sf:version helper: reports exactly which copy of the sf plugin is running,
// the copy this script belongs to. Reads the manifest version, then the
// commit: HEAD plus any uncommitted changes for a git checkout (for example
// one loaded with --plugin-dir), or the commit Claude Code recorded in
// installed_plugins.json for a marketplace install. A sha256 digest over the
// plugin's files fingerprints the exact contents either way. Prints JSON and
// writes nothing.
//
// Usage: node version.js
//
// Exit codes: 0 ok, 1 error (no readable plugin manifest), 2 usage error.

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGIN_ROOT = fs.realpathSync(path.resolve(__dirname, '..', '..', '..'));
const MANIFEST = '.claude-plugin/plugin.json';
// .in_use holds Claude Code's per-session locks inside an installed copy.
const SKIP_DIRS = new Set(['.git', '.in_use']);

function out(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function git(args) {
  try {
    return execFileSync('git', args, { cwd: PLUGIN_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return null;
  }
}

function nulList(text) {
  return text.split('\0').filter(Boolean);
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

// Only when this plugin's manifest is tracked: a plugin copied into some
// other repository's ignored directory is not a checkout of the plugin.
function checkout() {
  if (git(['ls-files', '--error-unmatch', '--', MANIFEST]) === null) return null;
  const prefix = git(['rev-parse', '--show-prefix']).trim();
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const entries = nulList(git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']));
  const changes = [];
  for (let i = 0; i < entries.length; i++) {
    const code = entries[i].slice(0, 2);
    changes.push(`${code} ${entries[i].slice(3).slice(prefix.length)}`);
    if (/[RC]/.test(code)) i++; // -z puts a rename's source path in the next entry
  }
  const files = nulList(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.']));
  const head = git(['rev-parse', '--verify', '--quiet', 'HEAD']);
  return {
    commit: head === null ? null : head.trim(),
    branch: branch === null ? null : branch.trim(),
    changes,
    files,
  };
}

function walk(dir, rel = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) files.push(...walk(path.join(dir, entry.name), relPath));
    } else {
      files.push(relPath);
    }
  }
  return files;
}

// Claude Code's records of marketplace installs whose files are this copy.
function installs() {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  let records;
  try {
    records = JSON.parse(fs.readFileSync(path.join(configDir, 'plugins', 'installed_plugins.json'), 'utf8')).plugins;
  } catch {
    return [];
  }
  const found = [];
  for (const [id, list] of Object.entries(records || {})) {
    for (const r of Array.isArray(list) ? list : []) {
      let installPath;
      try {
        installPath = fs.realpathSync(r.installPath);
      } catch {
        continue;
      }
      if (installPath !== PLUGIN_ROOT) continue;
      found.push({
        id,
        scope: r.scope || null,
        projectPath: r.projectPath || null,
        commit: r.gitCommitSha || null,
        installedAt: r.installedAt || null,
        lastUpdated: r.lastUpdated || null,
      });
    }
  }
  return found;
}

// sha256 over one "<content sha256>  <path>" line per file, sorted by path.
// Symlinks contribute their target, not the file they point to.
function digest(files) {
  const lines = [];
  for (const rel of [...files].sort()) {
    const abs = path.join(PLUGIN_ROOT, rel);
    let stat;
    try {
      stat = fs.lstatSync(abs);
    } catch {
      continue; // tracked but deleted in the working tree
    }
    if (stat.isSymbolicLink()) lines.push(`${sha256(fs.readlinkSync(abs))}  ${rel}`);
    else if (stat.isFile()) lines.push(`${sha256(fs.readFileSync(abs))}  ${rel}`);
  }
  return { digest: `sha256:${sha256(lines.map((l) => `${l}\n`).join(''))}`, files: lines.length };
}

function summary(r) {
  const head = `${r.name} ${r.version}`;
  const contents = `contents ${r.digest.slice(0, 'sha256:'.length + 16)}`;
  if (r.source === 'checkout') {
    const on = r.branch ? ` on ${r.branch}` : ' (detached)';
    const n = r.changes.length;
    const dirty = n ? ` plus ${n} uncommitted change${n === 1 ? '' : 's'}` : '';
    return `${head}, commit ${r.commit}${on}${dirty}, from the git checkout at ${r.root} (${contents})`;
  }
  if (r.source === 'install') {
    const ids = [...new Set(r.installs.map((i) => i.id))].join(', ');
    const commit = r.commit ? `commit ${r.commit}` : 'commit not recorded';
    return `${head}, ${commit}, installed as ${ids} at ${r.root} (${contents})`;
  }
  return `${head}, commit unknown (neither a git checkout nor a recorded install), at ${r.root} (${contents})`;
}

function main(argv) {
  if (argv.length) {
    out({ ok: false, error: 'sf:version takes no arguments' });
    return 2;
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, MANIFEST), 'utf8'));
  } catch (err) {
    out({ ok: false, error: `cannot read ${MANIFEST} under ${PLUGIN_ROOT}: ${err.message}` });
    return 1;
  }
  const co = checkout();
  const inst = installs();
  const commits = [...new Set(inst.map((i) => i.commit))];
  const result = {
    ok: true,
    name: manifest.name || null,
    version: manifest.version || null,
    source: co ? 'checkout' : inst.length ? 'install' : 'unknown',
    commit: co ? co.commit : commits.length === 1 ? commits[0] : null,
    branch: co ? co.branch : null,
    dirty: co ? co.changes.length > 0 : null,
    changes: co ? co.changes : [],
    installs: inst,
    ...digest(co ? co.files : walk(PLUGIN_ROOT)),
    root: PLUGIN_ROOT,
  };
  result.summary = summary(result);
  out(result);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
