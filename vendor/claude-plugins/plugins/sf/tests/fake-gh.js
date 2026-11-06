#!/usr/bin/env node
'use strict';
// A fake `gh` for the pr-feedback-request tests, installed first on PATH. It serves one PR (only
// the fields `--json` asks for) and its conversation comments from the JSON file at FAKE_GH_DB,
// and appends each call to its `calls`:
//
//   { "pr": { "number", "url", "state", "isDraft" } | null, "comments": [{ "id", "body", "html_url" }],
//     "failPost": false, "failPage": null, "calls": [] }
//
// It answers only what the helper runs: `gh pr view [<PR>] --json ...`, `gh api --hostname <host>
// <comments path>?per_page=N&page=P`, and the same path with `--method POST --input -`.

const fs = require('fs');

const db = process.env.FAKE_GH_DB;
const state = JSON.parse(fs.readFileSync(db, 'utf8'));
const args = process.argv.slice(2);
state.calls.push(args);

function finish(code, stdout = '', stderr = '') {
  fs.writeFileSync(db, JSON.stringify(state, null, 2));
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exit(code);
}

if (args[0] === 'pr' && args[1] === 'view') {
  if (!state.pr) finish(1, '', 'no pull requests found for branch "feature"\n');
  const fields = args[args.indexOf('--json') + 1].split(',');
  finish(0, JSON.stringify(Object.fromEntries(fields.map((f) => [f, state.pr[f]]))) + '\n');
}

if (args[0] === 'api') {
  const target = args.find((a) => a.startsWith('repos/'));
  const [path, query = ''] = target.split('?');
  const expected = new URL(state.pr.url).pathname.replace(/^\/([^/]+)\/([^/]+)\/pull\/(\d+).*/, 'repos/$1/$2/issues/$3/comments');
  if (path !== expected) finish(1, '', `HTTP 404: Not Found (${path})\n`);
  if (args.includes('POST')) {
    if (state.failPost) finish(1, '', 'HTTP 403: Resource not accessible by integration\n');
    const { body } = JSON.parse(fs.readFileSync(0, 'utf8'));
    const id = state.comments.length + 1;
    const comment = { id, body, html_url: `${state.pr.url}#issuecomment-${id}` };
    state.comments.push(comment);
    finish(0, JSON.stringify(comment) + '\n');
  }
  const params = new URLSearchParams(query);
  if (!params.has('per_page') || !params.has('page')) finish(1, '', `fake gh: unpaged comments call: ${target}\n`);
  const perPage = Number(params.get('per_page'));
  const page = Number(params.get('page'));
  if (page === state.failPage) finish(1, '', 'HTTP 502: Bad Gateway\n');
  finish(0, JSON.stringify(state.comments.slice((page - 1) * perPage, page * perPage)) + '\n');
}

finish(1, '', `fake gh: unexpected call: ${args.join(' ')}\n`);
