'use strict';
// Tests for the sf:version helper against plugin copies in temp directories:
// a git checkout (HEAD, branch, changes scoped to the plugin directory), a
// marketplace install matched through Claude Code's install records, a copy
// that is neither, the content digest, and the error exits.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const h = require('./helpers');

const VERSION = path.join(h.PLUGIN_ROOT, 'skills', 'version', 'scripts', 'version.js');
const SCRIPT_REL = 'skills/version/scripts/version.js';

// A minimal plugin copy: a manifest, a skill file, and the helper itself.
function mkPlugin(dir) {
  h.write(dir, '.claude-plugin/plugin.json', JSON.stringify({ name: 'sf', version: '9.8.7' }) + '\n');
  h.write(dir, 'skills/version/SKILL.md', '# version\n');
  h.write(dir, SCRIPT_REL, fs.readFileSync(VERSION, 'utf8'));
  return dir;
}

// A git repo holding the plugin under plugins/sf, plus a file outside it.
function mkCheckout() {
  const repo = h.mkTmpDir('sf-version-repo-');
  h.runGit(repo, ['init', '-q', '-b', 'main']);
  h.runGit(repo, ['config', 'user.email', 'test@example.com']);
  h.runGit(repo, ['config', 'user.name', 'Test']);
  h.runGit(repo, ['config', 'commit.gpgsign', 'false']);
  h.write(repo, 'README.md', '# repo\n');
  const root = mkPlugin(path.join(repo, 'plugins', 'sf'));
  h.commitAll(repo, 'init');
  return { repo, root };
}

function writeInstalls(configDir, plugins) {
  h.write(configDir, 'plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins }));
}

// Runs from an unrelated repository so the caller's directory cannot leak
// into the answer. env values replace the defaults; undefined removes one.
function runVersion(root, args = [], env = {}) {
  const merged = { ...process.env, CLAUDE_CONFIG_DIR: h.mkTmpDir('sf-version-config-'), ...env };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  const res = spawnSync('node', [path.join(root, SCRIPT_REL), ...args], {
    cwd: h.mkRepo(),
    encoding: 'utf8',
    timeout: 30000,
    env: merged,
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    json = null;
  }
  return { status: res.status, stdout: res.stdout || '', json };
}

test('checkout: HEAD, branch, and only the plugin directory changes', () => {
  const { repo, root } = mkCheckout();
  const head = h.runGit(repo, ['rev-parse', 'HEAD']).trim();

  const clean = runVersion(root);
  assert.strictEqual(clean.status, 0, clean.stdout);
  const { digest, summary, ...rest } = clean.json;
  assert.deepStrictEqual(rest, {
    ok: true,
    name: 'sf',
    version: '9.8.7',
    source: 'checkout',
    commit: head,
    branch: 'main',
    dirty: false,
    changes: [],
    installs: [],
    files: 3,
    root,
  });
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  assert.strictEqual(summary, `sf 9.8.7, commit ${head} on main, from the git checkout at ${root} (contents ${digest.slice(0, 23)})`);

  // Changes outside the plugin and ignored files inside it change nothing.
  h.write(repo, 'README.md', '# edited\n');
  h.write(repo, '.gitignore', '*.log\n');
  h.write(root, 'debug.log', 'noise\n');
  const outside = runVersion(root);
  assert.strictEqual(outside.json.dirty, false);
  assert.strictEqual(outside.json.digest, clean.json.digest);

  h.write(root, 'skills/version/SKILL.md', '# changed\n');
  h.write(root, 'skills/new/SKILL.md', '# new\n');
  const dirty = runVersion(root);
  assert.strictEqual(dirty.json.dirty, true);
  assert.deepStrictEqual(dirty.json.changes, [' M skills/version/SKILL.md', '?? skills/new/SKILL.md']);
  assert.strictEqual(dirty.json.files, 4);
  assert.notStrictEqual(dirty.json.digest, clean.json.digest);
  assert.match(dirty.json.summary, / on main plus 2 uncommitted changes, from the git checkout /);

  h.runGit(repo, ['checkout', '-q', '--', 'plugins/sf']);
  fs.rmSync(path.join(root, 'skills', 'new'), { recursive: true });
  h.runGit(repo, ['checkout', '-q', '--detach']);
  const detached = runVersion(root);
  assert.strictEqual(detached.json.branch, null);
  assert.strictEqual(detached.json.dirty, false);
  assert.strictEqual(detached.json.digest, clean.json.digest);
  assert.match(detached.json.summary, new RegExp(`commit ${head} \\(detached\\), from the git checkout`));
});

test("install: a non-git copy is matched to Claude Code's install records by path", () => {
  const { root: checkoutRoot } = mkCheckout();
  const base = h.mkTmpDir('sf-version-install-');
  const root = mkPlugin(path.join(base, 'cache', 'aztec-labs', 'sf', '9.8.7'));
  h.write(root, '.in_use/1234', 'lock\n');
  fs.symlinkSync(root, path.join(base, 'link'));
  const record = { version: '9.8.7', installedAt: '2026-10-01T00:00:00.000Z', lastUpdated: '2026-10-02T00:00:00.000Z' };
  const sha = 'a'.repeat(40);
  const plugins = {
    'sf@aztec-labs': [
      { ...record, scope: 'user', installPath: path.join(base, 'link'), gitCommitSha: sha },
      { ...record, scope: 'project', projectPath: '/work/app', installPath: root, gitCommitSha: sha },
    ],
    'sf@elsewhere': [{ ...record, scope: 'user', installPath: path.join(base, 'missing'), gitCommitSha: 'b'.repeat(40) }],
  };
  const configDir = h.mkTmpDir('sf-version-config-');
  writeInstalls(configDir, plugins);

  const res = runVersion(root, [], { CLAUDE_CONFIG_DIR: configDir });
  assert.strictEqual(res.status, 0, res.stdout);
  assert.strictEqual(res.json.source, 'install');
  assert.strictEqual(res.json.commit, sha);
  assert.strictEqual(res.json.branch, null);
  assert.strictEqual(res.json.dirty, null);
  const install = (scope, projectPath) => ({
    id: 'sf@aztec-labs',
    scope,
    projectPath,
    commit: sha,
    installedAt: record.installedAt,
    lastUpdated: record.lastUpdated,
  });
  assert.deepStrictEqual(res.json.installs, [install('user', null), install('project', '/work/app')]);
  assert.strictEqual(
    res.json.summary,
    `sf 9.8.7, commit ${sha}, installed as sf@aztec-labs at ${root} (contents ${res.json.digest.slice(0, 23)})`,
  );
  // Same files as the checkout copy, so the same digest; .in_use is not part of it.
  assert.strictEqual(res.json.files, 3);
  assert.strictEqual(res.json.digest, runVersion(checkoutRoot).json.digest);

  // Without CLAUDE_CONFIG_DIR the records come from ~/.claude.
  const home = h.mkTmpDir('sf-version-home-');
  writeInstalls(path.join(home, '.claude'), plugins);
  const viaHome = runVersion(root, [], { CLAUDE_CONFIG_DIR: undefined, HOME: home });
  assert.strictEqual(viaHome.json.source, 'install');
  assert.strictEqual(viaHome.json.commit, sha);

  // Records that disagree on the commit leave it unknown.
  plugins['sf@aztec-labs'][1].gitCommitSha = 'c'.repeat(40);
  writeInstalls(configDir, plugins);
  const split = runVersion(root, [], { CLAUDE_CONFIG_DIR: configDir });
  assert.strictEqual(split.json.source, 'install');
  assert.strictEqual(split.json.commit, null);
  assert.match(split.json.summary, /, commit not recorded, installed as sf@aztec-labs /);
});

test('unknown: neither a checkout of the plugin nor a recorded install', () => {
  const loose = mkPlugin(h.mkTmpDir('sf-version-loose-'));
  const res = runVersion(loose);
  assert.strictEqual(res.status, 0, res.stdout);
  assert.strictEqual(res.json.source, 'unknown');
  assert.strictEqual(res.json.commit, null);
  assert.strictEqual(res.json.dirty, null);
  assert.match(res.json.summary, /^sf 9\.8\.7, commit unknown \(neither a git checkout nor a recorded install\), at /);

  // A copy inside another repository's ignored directory is not a checkout.
  const repo = h.mkRepo();
  h.write(repo, '.gitignore', 'vendor/\n');
  h.commitAll(repo, 'ignore vendor');
  const vendored = mkPlugin(path.join(repo, 'vendor', 'sf'));
  const inRepo = runVersion(vendored);
  assert.strictEqual(inRepo.json.source, 'unknown');
  assert.strictEqual(inRepo.json.commit, null);
  assert.strictEqual(inRepo.json.digest, res.json.digest);
});

test('errors: arguments are a usage error and an unreadable manifest fails', () => {
  const root = mkPlugin(h.mkTmpDir('sf-version-err-'));
  const usage = runVersion(root, ['--json']);
  assert.strictEqual(usage.status, 2);
  assert.deepStrictEqual(usage.json, { ok: false, error: 'sf:version takes no arguments' });

  fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), '{ not json');
  const broken = runVersion(root);
  assert.strictEqual(broken.status, 1);
  assert.strictEqual(broken.json.ok, false);
  assert.match(broken.json.error, /^cannot read \.claude-plugin\/plugin\.json under /);
});

test('the shipped helper reports this plugin', () => {
  const res = runVersion(h.PLUGIN_ROOT);
  assert.strictEqual(res.status, 0, res.stdout);
  const manifest = JSON.parse(fs.readFileSync(path.join(h.PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.strictEqual(res.json.name, manifest.name);
  assert.strictEqual(res.json.version, manifest.version);
  assert.strictEqual(res.json.root, fs.realpathSync(h.PLUGIN_ROOT));
});
