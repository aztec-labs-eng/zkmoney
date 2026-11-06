'use strict';
// Tests for the pr-feedback-request helper against a fake gh (tests/fake-gh.js): posting on new
// draft and ready PRs, finding an existing request on any page, leaving it untouched across
// repeated runs and draft/ready changes, skipping closed and merged PRs, and failures.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const h = require('./helpers');

const SKILL_DIR = path.join(h.PLUGIN_ROOT, 'skills', 'pr-feedback-request');
const SCRIPT = path.join(SKILL_DIR, 'scripts', 'feedback-request.mjs');
const TEMPLATE = fs.readFileSync(path.join(SKILL_DIR, 'templates', 'feedback-request.md'), 'utf8');
const MARKER = '<!-- sf:pr-feedback-request:v1 -->';
const URL = 'https://github.com/acme/app/pull/42';

// A bin directory whose `gh` runs the fake, shared by every test.
const BIN = h.mkTmpDir('sf-fr-bin-');
fs.writeFileSync(path.join(BIN, 'gh'), `#!/bin/sh\nexec node "${path.join(__dirname, 'fake-gh.js')}" "$@"\n`);
fs.chmodSync(path.join(BIN, 'gh'), 0o755);

// A temp db for the fake gh, in a directory the helper also runs in.
function fakeGh({ pr = { number: 42, url: URL, state: 'OPEN', isDraft: false }, comments = [], failPost = false, failPage = null } = {}) {
  const dir = h.mkTmpDir('sf-fr-');
  const db = path.join(dir, 'db.json');
  fs.writeFileSync(db, JSON.stringify({ pr, comments, failPost, failPage, calls: [] }));
  return {
    dir,
    db,
    read: () => JSON.parse(fs.readFileSync(db, 'utf8')),
    set: (change) => {
      const state = JSON.parse(fs.readFileSync(db, 'utf8'));
      fs.writeFileSync(db, JSON.stringify({ ...state, ...change(state) }));
    },
  };
}

function run(fake, args = [URL]) {
  const res = spawnSync('node', [SCRIPT, ...args], {
    cwd: fake.dir,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, FAKE_GH_DB: fake.db },
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    json = null;
  }
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', json };
}

const comment = (id, body) => ({ id, body, html_url: `${URL}#issuecomment-${id}` });
const fillers = (n) => Array.from({ length: n }, (_, i) => comment(i + 1, `comment ${i + 1}`));
const posts = (fake) => fake.read().calls.filter((c) => c.includes('POST'));

test('the template is the comment from the ticket, marker first', () => {
  assert.ok(TEMPLATE.startsWith(`${MARKER}\n`));
  assert.match(TEMPLATE, /^\*\*How easy was this PR to review\? Tick one:\*\*$/m);
  for (const option of ['😕 Hard to review', '👍 Easy to review', '🚀 Worth copying']) {
    assert.ok(TEMPLATE.includes(`- [ ] ${option}\n`), option);
  }
});

for (const isDraft of [false, true]) {
  test(`posts the request on a new ${isDraft ? 'draft' : 'ready'} PR`, () => {
    const fake = fakeGh({ pr: { number: 42, url: URL, state: 'OPEN', isDraft } });
    const res = run(fake);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(res.json.action, 'posted');
    assert.strictEqual(res.json.comment, `${URL}#issuecomment-1`);
    assert.ok(res.json.summary.includes(res.json.comment));
    assert.deepStrictEqual(fake.read().calls[0], ['pr', 'view', URL, '--json', 'number,url,state']);
    assert.deepStrictEqual(fake.read().comments.map((c) => c.body), [TEMPLATE]);
    const post = posts(fake)[0];
    assert.deepStrictEqual(post.slice(0, 6), ['api', '--hostname', 'github.com', '--method', 'POST', 'repos/acme/app/issues/42/comments']);
  });
}

test('posts on an open PR that has other comments but no request', () => {
  const fake = fakeGh({ comments: [comment(1, 'LGTM'), comment(2, 'Mentions sf:pr-feedback-request in prose')] });
  const res = run(fake);
  assert.strictEqual(res.json.action, 'posted');
  assert.strictEqual(fake.read().comments.length, 3);
});

test('leaves an existing request, its ticks, and its replies untouched', () => {
  const ticked = TEMPLATE.replace('- [ ] 👍', '- [x] 👍');
  const before = [comment(1, 'CI bot says hi'), comment(2, ticked), comment(3, 'Would have liked a screenshot.')];
  const fake = fakeGh({ comments: before });
  const res = run(fake);
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  assert.strictEqual(res.json.action, 'exists');
  assert.strictEqual(res.json.comment, `${URL}#issuecomment-2`);
  assert.deepStrictEqual(fake.read().comments, before);
  assert.deepStrictEqual(posts(fake), []);
});

test('finds a request past the first page of comments', () => {
  const comments = fillers(250);
  comments[229].body = TEMPLATE;
  const fake = fakeGh({ comments });
  const res = run(fake);
  assert.strictEqual(res.json.action, 'exists');
  assert.strictEqual(res.json.comment, `${URL}#issuecomment-230`);
  const pages = fake.read().calls.filter((c) => c[0] === 'api').map((c) => c.at(-1));
  assert.deepStrictEqual(pages, [1, 2, 3].map((p) => `repos/acme/app/issues/42/comments?per_page=100&page=${p}`));
  assert.deepStrictEqual(posts(fake), []);
});

test('reads every page before posting, including a full last page', () => {
  const fake = fakeGh({ comments: fillers(200) });
  const res = run(fake);
  assert.strictEqual(res.json.action, 'posted');
  const pages = fake.read().calls.filter((c) => c[0] === 'api' && !c.includes('POST'));
  assert.strictEqual(pages.length, 3);
});

test('repeated runs and draft/ready changes post the request once', () => {
  const fake = fakeGh({ pr: { number: 42, url: URL, state: 'OPEN', isDraft: true } });
  assert.strictEqual(run(fake).json.action, 'posted');
  fake.set((s) => ({ comments: [{ ...s.comments[0], body: s.comments[0].body.replace('- [ ] 🚀', '- [x] 🚀') }] }));
  const ticked = fake.read().comments;
  for (const isDraft of [false, true, false]) {
    fake.set((s) => ({ pr: { ...s.pr, isDraft } }));
    assert.strictEqual(run(fake).json.action, 'exists');
  }
  assert.deepStrictEqual(fake.read().comments, ticked);
  assert.strictEqual(posts(fake).length, 1);
});

for (const state of ['MERGED', 'CLOSED']) {
  test(`leaves a ${state.toLowerCase()} PR untouched`, () => {
    const fake = fakeGh({ pr: { number: 42, url: URL, state, isDraft: false } });
    const res = run(fake);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.strictEqual(res.json.action, 'skipped');
    assert.match(res.json.summary, new RegExp(state.toLowerCase()));
    assert.deepStrictEqual(fake.read().calls.map((c) => c[0]), ['pr']);
  });
}

test('accepts a number, #number, or no argument for the current branch', () => {
  for (const [args, view] of [[['42'], '42'], [['#42'], '42'], [[], '--json']]) {
    const fake = fakeGh();
    assert.strictEqual(run(fake, args).json.action, 'posted');
    assert.strictEqual(fake.read().calls[0][2], view);
  }
});

test('uses the PR host for GitHub Enterprise', () => {
  const ghe = 'https://ghe.acme.dev/acme/app/pull/7';
  const fake = fakeGh({ pr: { number: 7, url: ghe, state: 'OPEN', isDraft: false } });
  const res = run(fake, [ghe]);
  assert.strictEqual(res.json.action, 'posted');
  assert.ok(fake.read().calls.filter((c) => c[0] === 'api').every((c) => c[2] === 'ghe.acme.dev'));
});

test('bad arguments are usage errors that call nothing', () => {
  for (const args of [['feature-branch'], ['42', '43']]) {
    const fake = fakeGh();
    const res = run(fake, args);
    assert.strictEqual(res.status, 2);
    assert.strictEqual(res.json.ok, false);
    assert.deepStrictEqual(fake.read().calls, []);
  }
});

test('a failed post or a missing PR is reported, not thrown', () => {
  const failing = fakeGh({ failPost: true });
  const post = run(failing);
  assert.strictEqual(post.status, 1);
  assert.strictEqual(post.json.ok, false);
  assert.match(post.json.error, /^posting the request failed: .*403/);
  assert.deepStrictEqual(failing.read().comments, []);

  const missing = run(fakeGh({ pr: null }), []);
  assert.strictEqual(missing.status, 1);
  assert.match(missing.json.error, /^reading the PR failed: no pull requests found/);
});

test('a failed page read posts nothing, so a later run cannot duplicate', () => {
  const fake = fakeGh({ comments: fillers(150), failPage: 2 });
  const res = run(fake);
  assert.strictEqual(res.status, 1);
  assert.match(res.json.error, /^listing the comments failed: .*502/);
  assert.deepStrictEqual(posts(fake), []);
});
