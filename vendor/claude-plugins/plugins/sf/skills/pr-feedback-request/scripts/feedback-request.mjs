#!/usr/bin/env node
// feedback-request: posts, once per open GitHub PR, the comment that asks its reviewers how easy
// the PR was to review (templates/feedback-request.md). Needs `gh`, signed in.
//
// Usage: node feedback-request.mjs [<PR number or URL>]
//
// With no argument it uses the current branch's PR. It reads every page of the PR's conversation
// comments and posts the comment only when none of them holds the marker on the template's first
// line, so repeated runs and draft/ready changes never duplicate it. An existing comment, its
// ticked boxes, and its replies are never edited. A closed or merged PR is left alone.
//
// Prints JSON: { ok, action, comment, summary }, where action is "posted", "exists", or "skipped"
// (the PR is closed or merged) and comment is the request's URL, or { ok: false, error } on
// failure.
// Exit codes: 0 posted, exists, or skipped; 1 gh or GitHub failed; 2 bad usage.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const MARKER = '<!-- sf:pr-feedback-request:v1 -->';
const TEMPLATE = new URL('../templates/feedback-request.md', import.meta.url);
const PER_PAGE = 100;

class UsageError extends Error {}

// Runs gh and parses its JSON output; `what` names the call in any error.
function gh(what, args, input) {
  const res = spawnSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`${what} failed: ${(res.stderr || res.error?.message || '').trim()}`);
  try {
    return JSON.parse(res.stdout);
  } catch {
    throw new Error(`${what} returned non-JSON: ${res.stdout.slice(0, 200)}`);
  }
}

function parseArgs(argv) {
  if (argv.length > 1) throw new UsageError(`expected at most one PR, got: ${argv.join(' ')}`);
  const [arg] = argv;
  if (arg === undefined) return null;
  const pr = arg.replace(/^#/, '');
  if (/^\d+$/.test(pr) || /^https?:\/\//.test(pr)) return pr;
  throw new UsageError(`not a PR number or URL: ${arg}`);
}

// The host and API path of a PR's conversation comments, from its web URL.
function commentsPath(url) {
  const { host, pathname } = new URL(url);
  const match = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(pathname);
  if (!match) throw new Error(`not a pull request URL: ${url}`);
  const [, owner, repo, number] = match;
  return { host, path: `repos/${owner}/${repo}/issues/${number}/comments` };
}

// The first conversation comment holding the marker, reading every page; null when there is none.
function findRequest({ host, path }) {
  for (let page = 1; ; page++) {
    const comments = gh('listing the comments', ['api', '--hostname', host, `${path}?per_page=${PER_PAGE}&page=${page}`]);
    const found = comments.find((c) => c.body?.includes(MARKER));
    if (found) return found;
    if (comments.length < PER_PAGE) return null;
  }
}

function run(arg) {
  const body = readFileSync(TEMPLATE, 'utf8');
  if (!body.includes(MARKER)) throw new Error(`the template no longer holds the marker ${MARKER}`);
  const pr = gh('reading the PR', ['pr', 'view', ...(arg ? [arg] : []), '--json', 'number,url,state']);
  if (pr.state !== 'OPEN') {
    return { ok: true, action: 'skipped', summary: `PR #${pr.number} is ${pr.state.toLowerCase()}; left it untouched.` };
  }
  const where = commentsPath(pr.url);
  const existing = findRequest(where);
  if (existing) {
    const summary = `PR #${pr.number} already has the feedback request: ${existing.html_url}`;
    return { ok: true, action: 'exists', comment: existing.html_url, summary };
  }
  const args = ['api', '--hostname', where.host, '--method', 'POST', where.path, '--input', '-'];
  const posted = gh('posting the request', args, JSON.stringify({ body }));
  const summary = `Posted the feedback request on PR #${pr.number}: ${posted.html_url}`;
  return { ok: true, action: 'posted', comment: posted.html_url, summary };
}

const out = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
try {
  out(run(parseArgs(process.argv.slice(2))));
} catch (error) {
  out({ ok: false, error: error.message });
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
