#!/usr/bin/env node
// merge-requirements: fails while the PR description's "Required before merging" section has an
// open item, so a required status check can block the merge. Standalone and dependency-free
// (Node 18+): a repository copies this one file into its tree and runs it from CI. The sf plugin's
// merge-requirements skill installs it.
//
// The section is the part of the PR body between these two lines:
//
//   <!-- merge-requirements:start -->
//   <!-- merge-requirements:end -->
//
// Each `- [ ]` or `- [x]` line between them is an item. An item may end with a condition, checked
// against the PR's files, that then alone decides whether the item is resolved:
//
//   - [ ] Delete the placeholder copy. <!-- resolved-when: absent "TODO(copy)" in src/copy.ts -->
//
// `absent "<text>"` holds when no tracked file contains the text, or, with `in <pathspec>...`, no
// tracked file those git pathspecs match; each pathspec must match a tracked file. An item with no
// condition is resolved when its box is ticked.
//
// Usage: node merge-requirements.mjs [check|sync] [--body-file <path|->] [--repo <dir>]
//
//   check  (default) Exit 1 if any item is open, else 0. A body with no section passes.
//   sync   Set each conditioned item's box to match its condition, then check. On a pull_request
//          event it writes a changed body back to the PR; with --body-file it prints the synced
//          body on stdout and the report on stderr.
//
// The body is read from --body-file, else from the pull_request event at GITHUB_EVENT_PATH, fetched
// fresh from the API when GITHUB_TOKEN is set. --repo is the git checkout of the PR head that
// conditions are checked against (default: the working directory).
//
// Exit codes: 0 every item resolved, 1 an item is open or the section is malformed, 2 bad usage.

import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const START = '<!-- merge-requirements:start -->';
const END = '<!-- merge-requirements:end -->';
const ITEM = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.*)$/;
const CONDITION = /<!--\s*resolved-when:\s*(.*?)\s*-->/;
const ABSENT = /^absent\s+"([^"]+)"(?:\s+in\s+(.+))?$/;

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { mode: 'check', bodyFile: undefined, repo: process.cwd() };
  const args = [...argv];
  if (args[0] === 'check' || args[0] === 'sync') opts.mode = args.shift();
  const value = (flag) => {
    if (!args.length) throw new UsageError(`${flag} needs a value`);
    return args.shift();
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--body-file') opts.bodyFile = value(arg);
    else if (arg === '--repo') opts.repo = value(arg);
    else throw new UsageError(`unknown argument: ${arg}`);
  }
  return opts;
}

// The section's items, each with the index of its line. Null when the body has no section.
function parseRequirements(body) {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => line.trim() === START);
  if (start === -1) return null;
  const end = lines.findIndex((line, i) => i > start && line.trim() === END);
  if (end === -1) throw new Error(`the PR description has "${START}" but no "${END}" after it`);
  const items = [];
  for (let i = start + 1; i < end; i++) {
    const match = ITEM.exec(lines[i]);
    if (!match) continue;
    items.push({
      line: i,
      checked: match[2] !== ' ',
      label: match[4].replace(CONDITION, '').trim(),
      condition: CONDITION.exec(match[4])?.[1],
    });
  }
  const before = lines.slice(0, start).join('\n').replace(/<!--[\s\S]*?-->/g, '').trim();
  return { lines, items, first: before === '' };
}

// Runs git in `repo` for its exit status (0 or 1) and stderr; throws on any other outcome.
function git(repo, args) {
  const result = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (result.status === 0 || result.status === 1) return result;
  const reason = (result.stderr || result.error?.message || '').trim();
  throw new Error(`git ${args[0]} failed: ${reason}`);
}

// Whether `condition` holds in the checkout at `repo`. Throws on a condition it cannot evaluate.
function holds(condition, repo) {
  const absent = ABSENT.exec(condition);
  if (!absent) throw new Error(`unknown condition "${condition}"`);
  const [, text, pathspecs] = absent;
  const specs = pathspecs ? ['--', ...pathspecs.trim().split(/\s+/)] : [];
  if (git(repo, ['grep', '-q', '-F', '-e', text, ...specs]).status === 0) return false;
  if (specs.length) {
    // git grep finds nothing in a mistyped or deleted path either, which must not resolve the item.
    const files = git(repo, ['ls-files', '--error-unmatch', ...specs]);
    if (files.status === 1) {
      const unmatched = [...files.stderr.matchAll(/pathspec '(.*?)' did not match/g)];
      const names = unmatched.map((m) => m[1]).join(' ') || pathspecs.trim();
      throw new Error(`no tracked file matches ${names}`);
    }
  }
  return true;
}

function resolveItems(items, repo) {
  return items.map((item) => {
    if (item.condition === undefined) return { ...item, resolved: item.checked };
    try {
      return { ...item, resolved: holds(item.condition, repo) };
    } catch (error) {
      return { ...item, resolved: false, error: error.message };
    }
  });
}

function syncedBody(lines, items) {
  const next = [...lines];
  for (const item of items) {
    if (item.condition === undefined || item.error) continue;
    const box = item.resolved ? 'x' : ' ';
    next[item.line] = next[item.line].replace(ITEM, (_, open, _old, close, text) => {
      return `${open}${box}${close}${text}`;
    });
  }
  return next.join('\n');
}

function pullRequest() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    throw new UsageError('pass --body-file, or run on a pull_request event (GITHUB_EVENT_PATH)');
  }
  const event = JSON.parse(readFileSync(eventPath, 'utf8'));
  if (!event.pull_request) throw new UsageError('the triggering event is not a pull request');
  return {
    url: `${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${
      process.env.GITHUB_REPOSITORY || event.repository.full_name
    }/pulls/${event.pull_request.number}`,
    token: process.env.GITHUB_TOKEN,
    eventBody: event.pull_request.body ?? '',
  };
}

async function api(pr, method, payload) {
  const response = await fetch(pr.url, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${pr.token}`,
      'x-github-api-version': '2022-11-28',
      ...(payload ? { 'content-type': 'application/json' } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (!response.ok) throw new Error(`${method} ${pr.url}: HTTP ${response.status}`);
  return response.json();
}

// The event carries the body as it was when the run was queued; a re-run needs the current one.
async function currentBody(pr) {
  if (!pr.token) return pr.eventBody;
  try {
    return (await api(pr, 'GET')).body ?? '';
  } catch (error) {
    warn(`could not read the current PR description (${error.message}); using the event's copy`);
    return pr.eventBody;
  }
}

const inActions = () => process.env.GITHUB_ACTIONS === 'true';
// `sync --body-file` prints the body on stdout, so the report goes to stderr.
let log = console.log;
const escapeData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

function warn(message) {
  if (inActions()) log(`::warning title=Merge requirements::${escapeData(message)}`);
  else log(`warning: ${message}`);
}

function report(items, first) {
  const open = items.filter((item) => !item.resolved);
  for (const item of items) {
    let note = '';
    if (item.error) note = ` (${item.error})`;
    else if (item.condition) note = ` (resolved when ${item.condition})`;
    log(`${item.resolved ? '[x]' : '[ ]'} ${item.label}${note}`);
    if (!item.resolved && inActions()) {
      log(`::error title=Merge requirements::${escapeData(item.label)}`);
    }
  }
  if (!first) warn('the merge requirements are not the first section of the PR description');
  const summary = open.length
    ? `${open.length} of ${items.length} item(s) must be resolved before merging`
    : `all ${items.length} item(s) resolved`;
  log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = items.map((item) => `- [${item.resolved ? 'x' : ' '}] ${item.label}`).join('\n');
    const markdown = `### Merge requirements\n\n${summary}.\n\n${rows}\n`;
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  }
  return open.length ? 1 : 0;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const printBody = opts.mode === 'sync' && opts.bodyFile !== undefined;
  if (printBody) log = console.error;
  const pr = opts.bodyFile === undefined ? pullRequest() : null;
  const raw = pr
    ? await currentBody(pr)
    : readFileSync(opts.bodyFile === '-' ? 0 : opts.bodyFile, 'utf8');
  const body = raw.replace(/\r\n/g, '\n');
  const requirements = parseRequirements(body);
  if (!requirements) {
    if (printBody) process.stdout.write(body);
    log('no merge requirements in the PR description');
    return 0;
  }
  const items = resolveItems(requirements.items, opts.repo);
  if (opts.mode === 'sync') {
    const next = syncedBody(requirements.lines, items);
    if (printBody) process.stdout.write(next);
    else if (next !== body && pr.token) {
      try {
        await api(pr, 'PATCH', { body: next });
        log('updated the merge requirements in the PR description');
      } catch (error) {
        warn(`could not update the PR description (${error.message}); conditions still decide`);
      }
    } else if (next !== body) {
      warn('the boxes are out of date and there is no GITHUB_TOKEN to update them');
    }
  }
  return report(items, requirements.first);
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`merge-requirements: ${error.message}`);
    if (inActions()) console.log(`::error title=Merge requirements::${escapeData(error.message)}`);
    process.exit(error instanceof UsageError ? 2 : 1);
  },
);
