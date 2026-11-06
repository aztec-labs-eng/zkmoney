'use strict';
// Tests for the merge-requirements CI script against PR bodies and temp git repos: item parsing,
// conditions, box syncing, the GitHub event and API path (against a local fake API), annotations,
// and the exit codes.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const h = require('./helpers');

const SKILL_DIR = path.join(h.PLUGIN_ROOT, 'skills', 'merge-requirements');
const SCRIPT = path.join(SKILL_DIR, 'scripts', 'merge-requirements.mjs');

const START = '<!-- merge-requirements:start -->';
const END = '<!-- merge-requirements:end -->';

function requirements(...items) {
  return [START, '## Required before merging', '', ...items, END].join('\n');
}

// Runs the script asynchronously so an in-process fake API can answer it. env values replace the
// defaults; undefined removes one.
function run(args, { body, repo, env = {} } = {}) {
  const merged = { ...process.env, ...env };
  const ci = ['GITHUB_ACTIONS', 'GITHUB_EVENT_PATH', 'GITHUB_TOKEN', 'GITHUB_STEP_SUMMARY'];
  for (const key of [...ci, 'GITHUB_API_URL', 'GITHUB_REPOSITORY']) {
    if (!(key in env)) delete merged[key];
  }
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  const argv = [SCRIPT, ...args];
  if (body !== undefined) argv.push('--body-file', '-');
  if (repo) argv.push('--repo', repo);
  return new Promise((resolve, reject) => {
    const child = spawn('node', argv, { cwd: repo || h.mkTmpDir('sf-mr-cwd-'), env: merged });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(body ?? '');
  });
}

// A repo whose src/copy.ts holds the marker and whose README mentions it too.
function mkRepo({ marker = true } = {}) {
  const repo = h.mkRepo({ runbook: false });
  h.write(repo, 'src/copy.ts', marker ? '// Proposed copy, pending review.\nexport default {}\n' : 'export default {}\n');
  h.write(repo, 'docs/notes.md', 'Mentions Proposed copy in prose.\n');
  h.commitAll(repo, 'copy');
  return repo;
}

const CONDITIONED = (box) =>
  `- [${box}] Approve the copy. <!-- resolved-when: absent "Proposed copy" in src/copy.ts -->`;

test('a body with no merge requirements passes', async () => {
  const res = await run(['check'], { body: '## Summary\n\n- [ ] not a merge item\n' });
  assert.strictEqual(res.status, 0);
  assert.match(res.stdout, /no merge requirements/);
});

test('an unticked item without a condition fails, a ticked one passes', async () => {
  const open = await run([], { body: requirements('- [ ] Merge #12 first.', '- [x] Done already.') });
  assert.strictEqual(open.status, 1);
  assert.match(open.stdout, /\[ \] Merge #12 first\./);
  assert.match(open.stdout, /1 of 2 item\(s\) must be resolved/);

  const done = await run([], { body: requirements('- [x] Merge #12 first.', '* [X] Done already.') });
  assert.strictEqual(done.status, 0);
  assert.match(done.stdout, /all 2 item\(s\) resolved/);
});

test('a condition alone decides its item, whatever its box says', async () => {
  const marked = mkRepo();
  const ticked = await run(['check'], { body: requirements(CONDITIONED('x')), repo: marked });
  assert.strictEqual(ticked.status, 1, 'a ticked box does not resolve an unmet condition');

  const clean = mkRepo({ marker: false });
  const unticked = await run(['check'], { body: requirements(CONDITIONED(' ')), repo: clean });
  assert.strictEqual(unticked.status, 0, 'a met condition resolves an unticked box');
  assert.match(unticked.stdout, /\[x\] Approve the copy\. \(resolved when absent "Proposed copy" in src\/copy\.ts\)/);
});

test('a condition without a pathspec searches every tracked file, and only tracked files', async () => {
  const repo = mkRepo({ marker: false });
  const item = '- [ ] Drop the marker. <!-- resolved-when: absent "Proposed copy" -->';
  const tracked = await run([], { body: requirements(item), repo });
  assert.strictEqual(tracked.status, 1, 'docs/notes.md is tracked and contains the text');

  fs.unlinkSync(path.join(repo, 'docs/notes.md'));
  h.commitAll(repo, 'drop notes');
  h.write(repo, 'scratch.txt', 'Proposed copy\n');
  const untracked = await run([], { body: requirements(item), repo });
  assert.strictEqual(untracked.status, 0, 'an untracked file does not count');
});

test('sync with --body-file prints the body with conditioned boxes set and the report on stderr', async () => {
  const repo = mkRepo({ marker: false });
  const body = [
    'Intro comment <!-- kept -->',
    '',
    requirements(CONDITIONED(' '), '- [ ] Merge #12 first.'),
    '',
    '## Context',
    '',
    '- [ ] an unrelated task list outside the section',
  ].join('\n');
  const res = await run(['sync'], { body, repo });
  assert.strictEqual(res.status, 1, 'the unconditioned item is still open');
  assert.strictEqual(res.stdout, body.replace(CONDITIONED(' '), CONDITIONED('x')));
  assert.match(res.stderr, /1 of 2 item\(s\) must be resolved/);
  assert.match(res.stderr, /not the first section/);

  const marked = mkRepo();
  const untick = await run(['sync'], { body: requirements(CONDITIONED('x')), repo: marked });
  assert.strictEqual(untick.stdout, requirements(CONDITIONED(' ')));
});

test('sync passes a body with no merge requirements through unchanged', async () => {
  const res = await run(['sync'], { body: '## Context\n\nNothing to do.' });
  assert.strictEqual(res.status, 0);
  assert.strictEqual(res.stdout, '## Context\n\nNothing to do.');
});

test('CRLF bodies parse', async () => {
  const res = await run([], { body: requirements('- [x] Done.').replace(/\n/g, '\r\n') });
  assert.strictEqual(res.status, 0);
});

test('a leading HTML comment does not make the section second', async () => {
  const res = await run([], { body: `<!-- template -->\n${requirements('- [x] Done.')}\n\n## Context` });
  assert.strictEqual(res.status, 0);
  assert.doesNotMatch(res.stdout, /not the first section/);
});

test('a pathspec that matches no tracked file keeps its item open', async () => {
  const repo = mkRepo({ marker: false });
  for (const specs of ['src/cpoy.ts', 'src/copy.ts src/cpoy.ts']) {
    const item = `- [ ] Approve the copy. <!-- resolved-when: absent "Proposed copy" in ${specs} -->`;
    const res = await run(['sync'], { body: requirements(item), repo });
    assert.strictEqual(res.status, 1, specs);
    assert.strictEqual(res.stdout, requirements(item), 'sync leaves the box alone');
    assert.match(res.stderr, /\[ \] Approve the copy\. \(no tracked file matches src\/cpoy\.ts\)/);
  }
});

test('a malformed section or condition fails', async () => {
  const unclosed = await run([], { body: `${START}\n- [x] Done.\n` });
  assert.strictEqual(unclosed.status, 1);
  assert.match(unclosed.stderr, /no "<!-- merge-requirements:end -->"/);

  const unknown = await run([], {
    body: requirements('- [x] Done. <!-- resolved-when: present "x" -->'),
    repo: mkRepo(),
  });
  assert.strictEqual(unknown.status, 1);
  assert.match(unknown.stdout, /unknown condition "present "x""/);
});

test('usage errors exit 2', async () => {
  for (const args of [['--nope'], ['check', '--body-file'], ['check']]) {
    const res = await run(args);
    assert.strictEqual(res.status, 2, args.join(' '));
  }
});

// A fake GitHub API serving one PR body; records each request.
async function fakeApi(body, { failPatch = false } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, data });
      if (req.method === 'PATCH' && failPatch) {
        res.writeHead(403).end('{}');
        return;
      }
      if (req.method === 'PATCH') body = JSON.parse(data).body;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ body }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() };
}

function eventFile(body) {
  const dir = h.mkTmpDir('sf-mr-event-');
  return h.write(dir, 'event.json', JSON.stringify({
    pull_request: { number: 7, body },
    repository: { full_name: 'org/repo' },
  }));
}

test('on a pull_request event, sync reads the current body and writes back a changed one', async () => {
  const repo = mkRepo({ marker: false });
  const stale = requirements('- [ ] Merge #12 first.');
  const current = requirements(CONDITIONED(' '));
  const api = await fakeApi(current);
  try {
    const summary = path.join(h.mkTmpDir('sf-mr-summary-'), 'summary.md');
    const res = await run(['sync'], {
      repo,
      env: {
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_PATH: eventFile(stale),
        GITHUB_API_URL: api.url,
        GITHUB_REPOSITORY: 'org/repo',
        GITHUB_TOKEN: 'tok',
        GITHUB_STEP_SUMMARY: summary,
      },
    });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.deepStrictEqual(api.requests.map((r) => `${r.method} ${r.url}`), [
      'GET /repos/org/repo/pulls/7',
      'PATCH /repos/org/repo/pulls/7',
    ]);
    assert.strictEqual(api.requests[0].auth, 'Bearer tok');
    assert.strictEqual(JSON.parse(api.requests[1].data).body, requirements(CONDITIONED('x')));
    assert.match(fs.readFileSync(summary, 'utf8'), /### Merge requirements\n\nall 1 item\(s\) resolved\./);

    const again = await run(['sync'], {
      repo,
      env: { GITHUB_EVENT_PATH: eventFile(stale), GITHUB_API_URL: api.url, GITHUB_TOKEN: 'tok' },
    });
    assert.strictEqual(again.status, 0);
    assert.strictEqual(api.requests.length, 3, 'an unchanged body is not written back');
  } finally {
    api.close();
  }
});

test('a failed write back warns and the conditions still decide', async () => {
  const repo = mkRepo({ marker: false });
  const api = await fakeApi(requirements(CONDITIONED(' ')), { failPatch: true });
  try {
    const res = await run(['sync'], {
      repo,
      env: {
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_PATH: eventFile(''),
        GITHUB_API_URL: api.url,
        GITHUB_TOKEN: 'tok',
      },
    });
    assert.strictEqual(res.status, 0);
    assert.match(res.stdout, /::warning title=Merge requirements::could not update the PR description \(PATCH .* HTTP 403\)/);
  } finally {
    api.close();
  }
});

test('without a token the event body is used and open items are annotated', async () => {
  const res = await run(['sync'], {
    env: { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: eventFile(requirements('- [ ] Merge #12 first.')) },
  });
  assert.strictEqual(res.status, 1);
  assert.match(res.stdout, /::error title=Merge requirements::Merge #12 first\./);
});

test('the workflow template runs the installed script path as the "Merge requirements" job', () => {
  const workflow = fs.readFileSync(path.join(SKILL_DIR, 'templates', 'merge-requirements.yml'), 'utf8');
  assert.match(workflow, /^\s+name: Merge requirements$/m);
  assert.match(workflow, /run: node \.github\/scripts\/merge-requirements\.mjs sync$/m);
  assert.match(workflow, /types: \[opened, edited, reopened, synchronize, ready_for_review\]/);
  assert.match(workflow, /actions\/checkout@[0-9a-f]{40} # v\d/);
  const skill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  assert.ok(skill.includes('`.github/scripts/merge-requirements.mjs`'));
  assert.ok(skill.includes('`Merge requirements`'));
});
