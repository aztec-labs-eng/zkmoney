'use strict';
// Tests for sf:review's snapshot helper: the tree it prints holds staged,
// unstaged, deleted, and untracked changes, including same-second edits and
// paths that changed between file and directory, leaves out ignored files
// and nested repositories, never changes the real index, and two snapshots
// diff to exactly the edits made between them.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const h = require('./helpers');

const SNAPSHOT = path.join(h.PLUGIN_ROOT, 'skills', 'review', 'scripts', 'snapshot.sh');

function snapshot(cwd) {
  // stderr is piped so git's "Ignoring path" note for nested repos stays quiet.
  return execFileSync('sh', [SNAPSHOT], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function changedFiles(repo, from, to) {
  return h.runGit(repo, ['diff', '--name-status', from, to]).trim().split('\n').sort();
}

test('a clean working tree snapshots to HEAD', () => {
  const repo = h.mkRepo({ runbook: false });
  assert.strictEqual(snapshot(repo), h.runGit(repo, ['rev-parse', 'HEAD^{tree}']).trim());
});

test('captures every kind of change without touching the real index', () => {
  const repo = h.mkRepo({ runbook: false });
  h.write(repo, '.gitignore', 'secret.env\n');
  h.write(repo, 'staged.txt', 'one\n');
  h.write(repo, 'sub/gone.txt', 'gone\n');
  h.commitAll(repo, 'fixture');

  h.write(repo, 'README.md', '# fixture\nedited\n');
  h.write(repo, 'staged.txt', 'two\n');
  h.runGit(repo, ['add', 'staged.txt']);
  fs.unlinkSync(path.join(repo, 'sub', 'gone.txt'));
  h.write(repo, 'sub/new.txt', 'new\n');
  h.write(repo, 'secret.env', 'ignored\n');
  fs.mkdirSync(path.join(repo, 'nested'));
  h.runGit(path.join(repo, 'nested'), ['init', '-q']);

  const index = h.runGit(repo, ['rev-parse', '--git-path', 'index']).trim();
  const before = fs.readFileSync(path.join(repo, index));

  const tree = snapshot(path.join(repo, 'sub'));

  assert.deepStrictEqual(changedFiles(repo, 'HEAD', tree), [
    'A\tsub/new.txt',
    'D\tsub/gone.txt',
    'M\tREADME.md',
    'M\tstaged.txt',
  ]);
  assert.ok(fs.readFileSync(path.join(repo, index)).equals(before), 'real index changed');
});

test('a staged file edited again in the same second keeps its latest content', () => {
  const repo = h.mkRepo({ runbook: false });
  // Backdate the file and the index to one second, as if both were written
  // then: git trusts the matching size and mtime unless the index's own
  // mtime shows the entry may be stale. ctime cannot be backdated.
  h.runGit(repo, ['config', 'core.trustctime', 'false']);
  const past = new Date(Date.now() - 10000);
  const readme = h.write(repo, 'README.md', 'bbb\n');
  fs.utimesSync(readme, past, past);
  h.runGit(repo, ['add', 'README.md']);
  h.write(repo, 'README.md', 'ccc\n');
  fs.utimesSync(readme, past, past);
  fs.utimesSync(path.join(repo, '.git', 'index'), past, past);

  const tree = snapshot(repo);

  assert.strictEqual(h.runGit(repo, ['show', `${tree}:README.md`]), 'ccc\n');
});

test('paths that changed between file and directory', () => {
  const repo = h.mkRepo({ runbook: false });
  h.write(repo, 'was-file', 'file\n');
  h.write(repo, 'was-dir/inner.txt', 'inner\n');
  h.commitAll(repo, 'fixture');

  fs.unlinkSync(path.join(repo, 'was-file'));
  h.write(repo, 'was-file/inner.txt', 'now a directory\n');
  fs.rmSync(path.join(repo, 'was-dir'), { recursive: true });
  h.write(repo, 'was-dir', 'now a file\n');

  assert.deepStrictEqual(changedFiles(repo, 'HEAD', snapshot(repo)), [
    'A\twas-dir',
    'A\twas-file/inner.txt',
    'D\twas-dir/inner.txt',
    'D\twas-file',
  ]);
});

test('two snapshots diff to only the edits made between them', () => {
  const repo = h.mkRepo({ runbook: false });
  h.write(repo, 'README.md', '# fixture\nchange\n');
  h.write(repo, 'new.txt', 'draft\n');
  const beforeFixes = snapshot(repo);

  h.write(repo, 'new.txt', 'fixed\n');
  const afterFixes = snapshot(repo);

  assert.deepStrictEqual(changedFiles(repo, beforeFixes, afterFixes), ['M\tnew.txt']);
  assert.match(h.runGit(repo, ['diff', beforeFixes, afterFixes]), /-draft\n\+fixed/);
});
