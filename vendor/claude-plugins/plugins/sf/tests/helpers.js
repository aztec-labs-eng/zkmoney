'use strict';
// Test helpers: temp git fixture repos and a runner for the triage CLI.
// Every fixture lives under a unique temp directory; nothing touches the
// developer's real repositories.

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGIN_ROOT = path.resolve(__dirname, '..');
const TRIAGE_DIR = path.join(PLUGIN_ROOT, 'skills', 'triage');
const TRIAGE = path.join(TRIAGE_DIR, 'scripts', 'triage.js');
const FAKE_LINEAR = path.join(__dirname, 'fake-linear.js');

function mkTmpDir(prefix) {
  // realpathSync: on macOS /var and /tmp are symlinks and git reports the
  // resolved path, so fixtures must use it too.
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function write(repo, rel, content) {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function commitAll(repo, message) {
  runGit(repo, ['add', '-A']);
  runGit(repo, ['commit', '-q', '-m', message]);
}

// Fresh repo with deterministic identity, a committed runbook unless
// opts.runbook is false, and an initial commit.
function mkRepo(opts = {}) {
  const dir = mkTmpDir('sf-triage-repo-');
  runGit(dir, ['init', '-q', '-b', 'main']);
  runGit(dir, ['config', 'user.email', 'test@example.com']);
  runGit(dir, ['config', 'user.name', 'Test']);
  runGit(dir, ['config', 'commit.gpgsign', 'false']);
  write(dir, 'README.md', '# fixture\n');
  if (opts.runbook !== false) write(dir, 'docs/triage-runbook.md', '# Triage runbook\n\n## Profiles\n\n### unit\n');
  commitAll(dir, 'init');
  return dir;
}

// opts.env adds variables. LINEAR_API_KEY is dropped unless opts.env sets
// it, so no test reaches Linear; opts.fakeLinear names a db file for the
// fake Linear that then replaces fetch in the CLI.
function runTriage(args, opts = {}) {
  const env = { ...process.env };
  delete env.LINEAR_API_KEY;
  delete env.SF_TRIAGE_FAKE_LINEAR;
  Object.assign(env, opts.env || {});
  const preload = [];
  if (opts.fakeLinear) {
    preload.push('--require', FAKE_LINEAR);
    env.SF_TRIAGE_FAKE_LINEAR = opts.fakeLinear;
  }
  const res = spawnSync('node', [...preload, TRIAGE, ...args], {
    cwd: opts.cwd || PLUGIN_ROOT,
    input: opts.stdin !== undefined ? opts.stdin : '',
    encoding: 'utf8',
    timeout: 30000,
    env,
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    json = null;
  }
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', json };
}

module.exports = { PLUGIN_ROOT, TRIAGE_DIR, TRIAGE, mkTmpDir, runGit, write, commitAll, mkRepo, runTriage };
