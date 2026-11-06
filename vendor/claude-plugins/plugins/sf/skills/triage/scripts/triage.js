#!/usr/bin/env node
'use strict';
// sf:triage helper CLI: the deterministic steps of the triage workflow.
// Argument guards, run and package setup, collecting reviewer output from
// their worktrees, result validation, aggregation and comment rendering, the
// Linear update plan, the sf:bugfix handoff, worktree cleanup, and eval
// scoring. Prints JSON. Talks to Linear only through lib/linear-api.js, and
// only when LINEAR_API_KEY is set: fetch, linear-plan without --state, and
// publish.
//
// Usage: node triage.js <command> [flags]
//   args                                   raw /sf:triage arguments on stdin
//   init --issue ID [--reviewers N] [--runbook PATH | --no-runbook] [--project DIR] [--dry-run]
//   repos --run DIR --repo NAME=PATH [--repo ...]
//   fetch --run DIR --issue ID
//   seal --run DIR | verify --run DIR
//   validate --run DIR --reviewer RN [--result FILE]
//   collect --run DIR --reviewer RN --worktree PATH [--branch NAME]
//   aggregate --run DIR [--contradiction TEXT ...]
//   linear-plan --run DIR [--state FILE]
//   publish --run DIR
//   handoff --run DIR --comment-url URL
//   cleanup --run DIR
//   score --cases FILE --actual FILE
//
// Exit codes: 0 ok, 1 error, 2 usage error, 3 precondition not met (triage
// stops before reviewers and makes no Linear changes).

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const decide = require('./lib/decide');
const linear = require('./lib/linear');
const linearApi = require('./lib/linear-api');

const SKILL_DIR = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.resolve(SKILL_DIR, '..', '..');
const RUNBOOK_NAME = 'triage-runbook.md';
const RUNBOOK_TEMPLATE = path.join(SKILL_DIR, 'references', 'runbook-template.md');
const REQUIRED_PACKAGE_FILES = ['issue.json', 'comments.json', 'sources.json'];
// Where a reviewer writes result.json and evidence/ inside its own worktree.
const REVIEW_DIR = path.join('.sf-triage', 'review');
const MAX_INLINE_LINES = 60;
const MAX_INLINE_BYTES = 4096;

class Stop extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

function out(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function tryGit(cwd, args) {
  try {
    return git(cwd, args).trim();
  } catch {
    return null;
  }
}

function parseFlags(argv, repeatable = []) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Stop(2, `unexpected argument ${a}`);
    const key = a.slice(2);
    const next = argv[i + 1];
    const value = next !== undefined && !next.startsWith('--') ? argv[++i] : true;
    if (repeatable.includes(key)) (flags[key] = flags[key] || []).push(value);
    else flags[key] = value;
  }
  return flags;
}

function requireFlag(flags, name) {
  if (typeof flags[name] !== 'string' || !flags[name]) throw new Stop(2, `--${name} <value> is required`);
  return flags[name];
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function optionalJson(file) {
  return fs.existsSync(file) ? readJson(file) : null;
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function pluginVersion() {
  try {
    return readJson(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json')).version || null;
  } catch {
    return null;
  }
}

function newRunId(now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${stamp}-${crypto.randomBytes(2).toString('hex')}`;
}

function repoName(root) {
  return path.basename(root).replace(/[^A-Za-z0-9._-]/g, '-') || 'repo';
}

function repoState(dir) {
  const root = tryGit(dir, ['rev-parse', '--show-toplevel']);
  if (!root) throw new Stop(3, `${dir} is not inside a Git repository`);
  return {
    root,
    dirty: git(root, ['status', '--porcelain', '--untracked-files=normal']).split('\n').filter(Boolean),
    head: tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    branch: tryGit(root, ['symbolic-ref', '--short', '-q', 'HEAD']),
  };
}

function requireClean(state, label) {
  if (!state.head) throw new Stop(3, `${label} has no commits yet`);
  if (state.dirty.length) {
    throw new Stop(
      3,
      `${label} has uncommitted changes. Triage assesses the checked-out commit and never changes it; commit or stash the changes and rerun.`,
      { uncommitted: state.dirty.slice(0, 20) },
    );
  }
}

function findRunbook(root, explicit) {
  const files = git(root, ['ls-tree', '-r', '-z', '--name-only', 'HEAD']).split('\0').filter(Boolean);
  const hint = `Add a ${RUNBOOK_NAME} based on ${RUNBOOK_TEMPLATE}, commit it, and rerun, or rerun /sf:triage with --no-runbook to let /run work out how to start the stack.`;
  let chosen;
  if (typeof explicit === 'string') {
    chosen = explicit.replace(/^\.\//, '');
    if (!files.includes(chosen)) throw new Stop(3, `Runbook ${explicit} is not committed at HEAD. ${hint}`);
  } else {
    const found = files.filter(
      (f) => path.posix.basename(f) === RUNBOOK_NAME && !/(^|\/)(node_modules|vendor|dist|build)\//.test(f),
    );
    if (found.length === 0) throw new Stop(3, `No committed ${RUNBOOK_NAME} found at HEAD. ${hint}`, { template: RUNBOOK_TEMPLATE });
    if (found.length > 1) {
      throw new Stop(3, `Several ${RUNBOOK_NAME} files found (${found.join(', ')}); pass --runbook <path> or name one in CLAUDE.md or AGENTS.md.`);
    }
    chosen = found[0];
  }
  return { path: chosen, blob: git(root, ['rev-parse', `HEAD:${chosen}`]).trim() };
}

function runPaths(flags) {
  const dir = path.resolve(requireFlag(flags, 'run'));
  const pkg = path.join(dir, 'package');
  if (!fs.existsSync(path.join(pkg, 'context.json'))) throw new Stop(1, `${dir} is not a triage run directory (no package/context.json)`);
  return {
    dir,
    pkg,
    reviewers: path.join(dir, 'reviewers'),
    context: readJson(path.join(pkg, 'context.json')),
  };
}

function reviewerIds(run) {
  return Array.from({ length: run.context.reviewers }, (_, i) => `R${i + 1}`);
}

function requireReviewer(run, flags) {
  const reviewer = requireFlag(flags, 'reviewer');
  if (!reviewerIds(run).includes(reviewer)) throw new Stop(2, `--reviewer must be one of ${reviewerIds(run).join(', ')}`);
  return reviewer;
}

function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function hasApiKey() {
  return decide.nonEmpty(process.env.LINEAR_API_KEY);
}

function apiClient() {
  if (!hasApiKey()) throw new Stop(3, 'LINEAR_API_KEY is not set; use the Linear integration instead');
  const apiKey = process.env.LINEAR_API_KEY.trim();
  // fetch rejects a header value with a line break by quoting the value, key
  // and all, so a malformed key stops here with a message that omits it.
  if (/[\x00-\x1f\x7f]/.test(apiKey)) throw new Stop(3, 'LINEAR_API_KEY must not contain line breaks or other control characters');
  return linearApi.createClient({ apiKey, fetch: globalThis.fetch });
}

// A missing issue or a rejected key is a precondition: triage stops.
function apiStop(e) {
  return e instanceof linearApi.LinearApiError && (e.notFound || e.unauthorized) ? new Stop(3, e.message) : e;
}

function cmdArgs() {
  const parsed = decide.parseTriageArgs(fs.readFileSync(0, 'utf8'));
  if (!parsed.ok) throw new Stop(2, parsed.error);
  out({ ...parsed, linearApi: hasApiKey() });
}

function cmdInit(flags) {
  const issue = decide.parseIssueRef(requireFlag(flags, 'issue'));
  if (!issue) throw new Stop(2, '--issue must be a Linear issue ID such as ENG-123');
  const rawReviewers = flags.reviewers === undefined ? String(decide.DEFAULT_REVIEWERS) : String(flags.reviewers);
  if (!/^[1-9]\d*$/.test(rawReviewers)) throw new Stop(2, '--reviewers must be a positive integer');
  const reviewers = Number(rawReviewers);
  for (const flag of ['dry-run', 'no-runbook']) {
    if (flags[flag] !== undefined && flags[flag] !== true) throw new Stop(2, `--${flag} takes no value`);
  }
  const dryRun = flags['dry-run'] === true;
  const noRunbook = flags['no-runbook'] === true;
  if (noRunbook && flags.runbook !== undefined) throw new Stop(2, '--runbook and --no-runbook cannot be combined');

  const repo = repoState(typeof flags.project === 'string' ? flags.project : process.cwd());
  requireClean(repo, 'The working tree');
  const runbook = noRunbook ? null : findRunbook(repo.root, flags.runbook);

  const base = path.join(repo.root, '.sf-triage');
  fs.mkdirSync(base, { recursive: true });
  const ignore = path.join(base, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');

  const runId = newRunId();
  const runDir = path.join(base, issue, runId);
  const pkg = path.join(runDir, 'package');
  for (const d of [path.join(pkg, 'attachments'), path.join(pkg, 'links'), path.join(runDir, 'reviewers')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  if (runbook) fs.writeFileSync(path.join(pkg, 'runbook.md'), git(repo.root, ['show', `${repo.head}:${runbook.path}`]));
  fs.copyFileSync(path.join(SKILL_DIR, 'references', 'reviewer.md'), path.join(pkg, 'reviewer.md'));
  fs.copyFileSync(path.join(SKILL_DIR, 'references', 'worth-fixing-policy.md'), path.join(pkg, 'policy.md'));
  const context = {
    schemaVersion: 1,
    issue,
    runId,
    createdAt: new Date().toISOString(),
    repoRoot: repo.root,
    commit: repo.head,
    branch: repo.branch,
    reviewers,
    dryRun,
    runbook,
    plugin: { name: 'sf', version: pluginVersion() },
  };
  writeJson(path.join(pkg, 'context.json'), context);
  writeJson(path.join(pkg, 'repos.json'), [
    { name: repoName(repo.root), primary: true, path: repo.root, commit: repo.head, branch: repo.branch },
  ]);
  out({ ok: true, runId, runDir, packageDir: pkg, commit: repo.head, branch: repo.branch, reviewers, dryRun, runbook, linearApi: hasApiKey() });
}

function cmdRepos(flags) {
  const run = runPaths(flags);
  if (fs.existsSync(path.join(run.pkg, 'manifest.json'))) throw new Stop(1, 'the package is sealed; record repositories before sealing');
  const specs = [].concat(flags.repo || []);
  if (!specs.length) throw new Stop(2, '--repo NAME=PATH is required');
  const reposFile = path.join(run.pkg, 'repos.json');
  const repos = readJson(reposFile);
  for (const spec of specs) {
    const m = typeof spec === 'string' ? /^([A-Za-z0-9._-]+)=(.+)$/.exec(spec) : null;
    if (!m) throw new Stop(2, `--repo must be NAME=PATH, got ${spec}`);
    const [, name, dir] = m;
    const state = repoState(path.resolve(dir));
    requireClean(state, `Repository ${name} (${state.root})`);
    const existing = repos.find((r) => r.name === name);
    if (existing && existing.primary) throw new Stop(2, `${name} is the primary repository's name; choose another`);
    if (repos.some((r) => r.path === state.root && r.name !== name)) throw new Stop(2, `${state.root} is already recorded under another name`);
    const entry = { name, primary: false, path: state.root, commit: state.head, branch: state.branch };
    if (existing) Object.assign(existing, entry);
    else repos.push(entry);
  }
  writeJson(reposFile, repos);
  out({ ok: true, repos });
}

// Write the issue, comments, Linear-hosted files, and linked issues into the
// package straight from the API, so nothing is retyped, and list them in
// sources.json. External links are left pending for the coordinator.
async function cmdFetch(flags) {
  const run = runPaths(flags);
  if (fs.existsSync(path.join(run.pkg, 'manifest.json'))) throw new Stop(1, 'the package is sealed; fetch before sealing');
  const issueId = decide.parseIssueRef(requireFlag(flags, 'issue'));
  if (issueId !== run.context.issue) throw new Stop(2, `--issue must be this run's issue, ${run.context.issue}`);
  if (fs.existsSync(path.join(run.pkg, 'issue.json'))) throw new Stop(1, 'this run already has issue.json; start a new run with init to fetch again');
  const client = apiClient();
  let bundle;
  try {
    bundle = await linearApi.captureIssue(client, issueId);
  } catch (e) {
    throw apiStop(e);
  }
  const sources = [];
  bundle.files.forEach((f, i) => {
    if (f.error) {
      sources.push({ ref: f.url, kind: 'attachment', status: 'unavailable', reason: f.error, from: f.from });
      return;
    }
    const rel = `attachments/${i + 1}-${f.name}`;
    fs.writeFileSync(path.join(run.pkg, rel), f.data);
    sources.push({ ref: f.url, kind: 'attachment', status: 'included', path: rel, from: f.from });
  });
  for (const l of bundle.linked) {
    if (l.error) {
      sources.push({ ref: l.identifier, kind: 'issue', status: 'unavailable', reason: l.error, relation: l.relation });
      continue;
    }
    const rel = `links/issue-${l.identifier}.json`;
    writeJson(path.join(run.pkg, rel), l.issue);
    sources.push({ ref: l.identifier, kind: 'issue', status: 'included', path: rel, relation: l.relation });
  }
  for (const x of bundle.external) sources.push({ ref: x.url, kind: x.kind, status: 'pending', from: x.from });
  writeJson(path.join(run.pkg, 'issue.json'), bundle.issue);
  writeJson(path.join(run.pkg, 'comments.json'), bundle.comments);
  writeJson(path.join(run.pkg, 'sources.json'), sources);
  out({
    ok: true,
    issue: bundle.issue.identifier,
    title: bundle.issue.title,
    comments: bundle.comments.length,
    files: sources.filter((s) => s.kind === 'attachment' && s.status === 'included').map((s) => s.path),
    linkedIssues: sources.filter((s) => s.kind === 'issue' && s.status === 'included').map((s) => s.ref),
    unavailable: sources.filter((s) => s.status === 'unavailable').map((s) => ({ ref: s.ref, reason: s.reason })),
    pending: bundle.external.map((x) => ({ ref: x.url, kind: x.kind })),
  });
}

function listFiles(dir, prefix = '') {
  const files = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) files.push(...listFiles(path.join(dir, ent.name), rel));
    else if (ent.isFile()) files.push(rel);
  }
  return files.sort();
}

function packageManifest(pkg) {
  const files = listFiles(pkg)
    .filter((rel) => rel !== 'manifest.json')
    .map((rel) => {
      const data = fs.readFileSync(path.join(pkg, rel));
      return { path: rel, sha256: sha256(data), bytes: data.length };
    });
  const packageDigest = `sha256:${sha256(files.map((f) => `${f.sha256}  ${f.path}\n`).join(''))}`;
  return { packageDigest, files };
}

function checkSources(pkg) {
  const sources = readJson(path.join(pkg, 'sources.json'));
  if (!Array.isArray(sources)) throw new Stop(1, 'package/sources.json must be an array');
  sources.forEach((s, i) => {
    const at = `sources.json[${i}]`;
    if (!decide.isObj(s) || !decide.nonEmpty(s.ref)) throw new Stop(1, `${at}.ref is required`);
    if (s.status === 'pending') {
      throw new Stop(1, `${at} (${s.ref}) is still pending: capture it into the package and mark it included, or mark it unavailable with a reason`);
    } else if (s.status === 'unavailable') {
      if (!decide.nonEmpty(s.reason)) throw new Stop(1, `${at} is unavailable but has no reason`);
    } else if (s.status === 'included') {
      if (!decide.nonEmpty(s.path) || !fs.existsSync(path.join(pkg, s.path))) throw new Stop(1, `${at}.path must name a file in the package`);
    } else {
      throw new Stop(1, `${at}.status must be included or unavailable`);
    }
  });
  return sources;
}

function cmdSeal(flags) {
  const run = runPaths(flags);
  const manifestFile = path.join(run.pkg, 'manifest.json');
  if (fs.existsSync(manifestFile)) throw new Stop(1, 'the package is already sealed');
  for (const f of REQUIRED_PACKAGE_FILES) {
    const file = path.join(run.pkg, f);
    if (!fs.existsSync(file)) throw new Stop(1, `package/${f} is missing; write it before sealing`);
    try {
      readJson(file);
    } catch (e) {
      throw new Stop(1, `package/${f} is not valid JSON: ${e.message}`);
    }
  }
  const sources = checkSources(run.pkg);
  const manifest = { schemaVersion: 1, sealedAt: new Date().toISOString(), ...packageManifest(run.pkg) };
  writeJson(manifestFile, manifest);
  // Files become read-only; directories stay writable so the run can be
  // deleted normally. verify detects any change, addition, or removal.
  for (const f of manifest.files) fs.chmodSync(path.join(run.pkg, f.path), 0o444);
  fs.chmodSync(manifestFile, 0o444);
  out({
    ok: true,
    packageDigest: manifest.packageDigest,
    files: manifest.files.length,
    unavailable: sources.filter((s) => s.status === 'unavailable').map((s) => s.ref),
  });
}

function verifyPackage(run) {
  const manifestFile = path.join(run.pkg, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Stop(1, 'the package is not sealed; run seal first');
  const sealed = readJson(manifestFile);
  const before = new Map(sealed.files.map((f) => [f.path, f.sha256]));
  const after = new Map(packageManifest(run.pkg).files.map((f) => [f.path, f.sha256]));
  const changed = [...before].filter(([p, h]) => after.has(p) && after.get(p) !== h).map(([p]) => p);
  const removed = [...before.keys()].filter((p) => !after.has(p));
  const added = [...after.keys()].filter((p) => !before.has(p));
  return { ok: !changed.length && !removed.length && !added.length, packageDigest: sealed.packageDigest, changed, added, removed };
}

function cmdVerify(flags) {
  const result = verifyPackage(runPaths(flags));
  out(result);
  if (!result.ok) process.exitCode = 1;
}

function validationContext(run) {
  const manifestFile = path.join(run.pkg, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Stop(1, 'the package is not sealed; run seal first');
  return {
    runId: run.context.runId,
    commit: run.context.commit,
    packageDigest: readJson(manifestFile).packageDigest,
    policyRules: decide.parsePolicyRules(fs.readFileSync(path.join(run.pkg, 'policy.md'), 'utf8')),
  };
}

function readSlot(ctx, reviewer, file) {
  if (!fs.existsSync(file)) return { reviewer, problem: 'no result.json' };
  let result;
  try {
    result = readJson(file);
  } catch (e) {
    return { reviewer, problem: `result.json is not valid JSON: ${e.message}` };
  }
  return { reviewer, result, validation: decide.validateResult(result, { ...ctx, reviewer }) };
}

// A collected result counts only if its worktree was on the pinned commit.
function loadSlot(run, ctx, reviewer) {
  const record = optionalJson(path.join(run.reviewers, reviewer, 'worktree.json'));
  if (record && record.head !== run.context.commit) {
    return { reviewer, problem: `its worktree was at ${record.head || 'an unknown commit'}, not the pinned commit` };
  }
  return readSlot(ctx, reviewer, path.join(run.reviewers, reviewer, 'result.json'));
}

// The reviewer validates its own result in its worktree with --result;
// the coordinator validates the collected copy.
function cmdValidate(flags) {
  const run = runPaths(flags);
  const reviewer = requireReviewer(run, flags);
  const ctx = validationContext(run);
  const slot = typeof flags.result === 'string'
    ? readSlot(ctx, reviewer, path.resolve(flags.result))
    : loadSlot(run, ctx, reviewer);
  if (slot.problem) {
    out({ ok: false, reviewer, errors: [slot.problem] });
    process.exitCode = 1;
    return;
  }
  out({ ok: slot.validation.valid, reviewer, verdict: slot.validation.verdict, errors: slot.validation.errors });
  if (!slot.validation.valid) process.exitCode = 1;
}

function copyTree(from, to) {
  for (const rel of listFiles(from)) {
    const target = path.join(to, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(from, rel), target);
  }
}

// Copy a reviewer's result and evidence out of its worktree into the run
// directory, recording the worktree, its branch, and the commit it was on.
// A relaunched reviewer has a new worktree; the earlier attempt is kept.
function cmdCollect(flags) {
  const run = runPaths(flags);
  const reviewer = requireReviewer(run, flags);
  const worktree = real(requireFlag(flags, 'worktree'));
  const source = path.join(worktree, REVIEW_DIR);
  if (!fs.existsSync(path.join(source, 'result.json'))) throw new Stop(1, `${reviewer} left no ${REVIEW_DIR}/result.json in ${worktree}`);
  const dir = path.join(run.reviewers, reviewer);
  const previous = optionalJson(path.join(dir, 'worktree.json'));
  if (previous && previous.worktree !== worktree) {
    let n = 1;
    while (fs.existsSync(`${dir}.attempt-${n}`)) n++;
    fs.renameSync(dir, `${dir}.attempt-${n}`);
  } else {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  copyTree(source, dir);
  const record = {
    worktree,
    branch: typeof flags.branch === 'string' ? flags.branch : null,
    head: tryGit(worktree, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    collectedAt: new Date().toISOString(),
  };
  writeJson(path.join(dir, 'worktree.json'), record);
  out({ ok: true, reviewer, dir, ...record, onPinnedCommit: record.head === run.context.commit });
}

// The test body is quoted in the comment only when the reproduction is one
// short text file inside the reviewer's directory.
function inlineReproduction(run, decision) {
  const primary = decision.slots.find((s) => s.valid && s.result.checks.reproducible.status === 'YES');
  if (!primary) return null;
  const artifacts = primary.result.checks.reproducible.reproduction.artifacts || [];
  if (artifacts.length !== 1) return null;
  const base = path.join(run.reviewers, primary.reviewer);
  const file = path.resolve(base, artifacts[0]);
  if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  const data = fs.readFileSync(file);
  if (data.length > MAX_INLINE_BYTES || data.includes(0)) return null;
  const text = data.toString('utf8');
  return text.split('\n').length > MAX_INLINE_LINES ? null : text;
}

function summarizeSlot(s) {
  if (!s.valid) return { reviewer: s.reviewer, valid: false, verdict: s.verdict, problem: s.problem };
  const checks = {};
  for (const name of decide.CHECKS) {
    const c = s.result.checks[name];
    checks[name] = { status: c.status };
    if (c.basis) checks[name].basis = c.basis;
    if (Array.isArray(c.rules)) checks[name].rules = c.rules;
  }
  return { reviewer: s.reviewer, valid: true, verdict: s.verdict, checks };
}

function cmdAggregate(flags) {
  const run = runPaths(flags);
  const integrity = verifyPackage(run);
  if (!integrity.ok) {
    throw new Stop(1, 'the review package changed after sealing, so reviewers may not have had identical inputs', integrity);
  }
  const ctx = validationContext(run);
  const entries = reviewerIds(run).map((r) => loadSlot(run, ctx, r));
  const decision = decide.aggregate(entries, [].concat(flags.contradiction || []).filter((c) => typeof c === 'string'));
  const vars = linear.commentVars({
    context: run.context,
    profile: optionalJson(path.join(run.pkg, 'profile.json')),
    stack: optionalJson(path.join(run.dir, 'stack.json')),
    decision,
    sources: optionalJson(path.join(run.pkg, 'sources.json')) || [],
    reproductionBody: inlineReproduction(run, decision),
    runDir: path.relative(run.context.repoRoot, run.dir),
  });
  const template = fs.readFileSync(path.join(SKILL_DIR, 'templates', linear.templateFile(decision)), 'utf8');
  const commentFile = path.join(run.dir, 'comment.md');
  fs.writeFileSync(commentFile, linear.commentBody(linear.renderTemplate(template, vars), run.context.runId, decision.verdict));
  const doc = {
    schemaVersion: 1,
    issue: run.context.issue,
    runId: run.context.runId,
    commit: run.context.commit,
    branch: run.context.branch,
    packageDigest: ctx.packageDigest,
    verdict: decision.verdict,
    labels: linear.verdictLabels(decision),
    reviewers: decision.slots.map(summarizeSlot),
    contradictions: decision.contradictions,
    questions: decision.questions,
    reasons: decision.reasons,
    relatedFindings: decision.relatedFindings.map((f) => ({ summary: f.summary, reviewers: f.reviewers })),
    generatedAt: new Date().toISOString(),
  };
  writeJson(path.join(run.dir, 'aggregate.json'), doc);
  out({ ok: true, ...doc, comment: commentFile });
}

function readAggregate(run) {
  const file = path.join(run.dir, 'aggregate.json');
  if (!fs.existsSync(file)) throw new Stop(1, 'no aggregate.json; run aggregate first');
  return readJson(file);
}

// Without --state, the state is read through the API (read-only, so a dry
// run may do it) and saved as linear-state.json.
async function cmdLinearPlan(flags) {
  const run = runPaths(flags);
  const agg = readAggregate(run);
  const commentFile = path.join(run.dir, 'comment.md');
  let state;
  if (flags.state !== undefined) {
    state = readJson(path.resolve(requireFlag(flags, 'state')));
  } else if (hasApiKey()) {
    try {
      state = await linearApi.readState(apiClient(), run.context.issue);
    } catch (e) {
      throw apiStop(e);
    }
    writeJson(path.join(run.dir, 'linear-state.json'), state);
  } else {
    throw new Stop(2, '--state <file> is required when LINEAR_API_KEY is not set');
  }
  if (!decide.isObj(state) || !decide.isObj(state.issue)) throw new Stop(1, 'the state file needs an issue object');
  const plan = linear.planLinearUpdate({
    runId: run.context.runId,
    verdict: agg.verdict,
    labels: agg.labels,
    body: fs.readFileSync(commentFile, 'utf8'),
    state,
  });
  // A dry run reports what a real run would do; nothing may be applied.
  plan.dryRun = run.context.dryRun === true;
  if (plan.dryRun) plan.notes.unshift('Dry run: Linear stays read-only. Nothing here is applied; it is what a real run would do.');
  writeJson(path.join(run.dir, 'linear-plan.json'), plan);
  const shown = { ...plan.comment };
  if (shown.body) shown.body = `(contents of ${commentFile})`;
  out({ ok: true, verdict: agg.verdict, ...plan, comment: shown });
}

// Apply the plan through the API in order, after re-planning from fresh
// state so a rerun applies only what is missing; record it in publish.json.
async function cmdPublish(flags) {
  const run = runPaths(flags);
  if (run.context.dryRun === true) throw new Stop(3, 'publish refuses a dry run: Linear stays read-only');
  const agg = readAggregate(run);
  if (!fs.existsSync(path.join(run.dir, 'linear-plan.json'))) throw new Stop(3, 'no linear-plan.json; run linear-plan first');
  const client = apiClient();
  const result = await linearApi.publish(client, {
    identifier: run.context.issue,
    runId: run.context.runId,
    verdict: agg.verdict,
    labels: agg.labels,
    body: fs.readFileSync(path.join(run.dir, 'comment.md'), 'utf8'),
  });
  if (result.plan) writeJson(path.join(run.dir, 'linear-plan.json'), { ...result.plan, dryRun: false });
  writeJson(path.join(run.dir, 'publish.json'), { ok: result.ok, verdict: agg.verdict, ...result.record });
  const notes = result.plan ? result.plan.notes : [];
  out({ ok: result.ok, verdict: agg.verdict, ...result.record, notes, publish: path.join(run.dir, 'publish.json') });
  if (!result.ok) process.exitCode = 1;
}

function cmdHandoff(flags) {
  const run = runPaths(flags);
  const agg = readAggregate(run);
  if (run.context.dryRun === true) throw new Stop(3, 'handoff is not available in a dry run: nothing was published to Linear');
  if (agg.verdict !== 'ACCEPT') throw new Stop(3, `handoff is only for ACCEPT; this run is ${agg.verdict}`);
  const commentUrl = requireFlag(flags, 'comment-url');
  const ctx = validationContext(run);
  const reproductions = reviewerIds(run)
    .map((r) => loadSlot(run, ctx, r))
    .filter((s) => s.validation && s.validation.valid && s.result.checks.reproducible.status === 'YES')
    .map((s) => {
      const dir = path.join(run.reviewers, s.reviewer);
      const r = s.result.checks.reproducible.reproduction;
      return {
        reviewer: s.reviewer,
        acceptanceCriteria: s.result.acceptanceCriteria,
        command: r.command,
        expected: r.expected,
        observed: r.observed,
        artifacts: (r.artifacts || []).map((a) => path.resolve(dir, a)),
        evidenceDir: path.join(dir, 'evidence'),
      };
    });
  if (!reproductions.length) throw new Stop(1, 'no valid reproduction found in the reviewer results');
  const handoff = {
    schemaVersion: 1,
    issue: run.context.issue,
    runId: run.context.runId,
    verdict: agg.verdict,
    commit: run.context.commit,
    branch: run.context.branch,
    repoRoot: run.context.repoRoot,
    commentUrl,
    acceptanceCriteria: reproductions[0].acceptanceCriteria,
    reproduction: reproductions[0],
    reproductions,
    aggregate: path.join(run.dir, 'aggregate.json'),
    createdAt: new Date().toISOString(),
  };
  const file = path.join(run.dir, 'handoff.json');
  writeJson(file, handoff);
  out({ ok: true, handoff: file, ...handoff });
}

function linkedWorktrees(root) {
  const trees = [];
  for (const line of git(root, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (line.startsWith('worktree ')) trees.push({ path: real(line.slice('worktree '.length)), branch: null });
    else if (line.startsWith('branch refs/heads/') && trees.length) trees[trees.length - 1].branch = line.slice('branch refs/heads/'.length);
  }
  return trees;
}

// Safe to delete only when no worktree has it checked out and every commit
// on it is also on another ref, so deleting it loses nothing.
function disposableBranch(root, branch) {
  const ref = `refs/heads/${branch}`;
  if (tryGit(root, ['rev-parse', '--verify', '--quiet', ref]) === null) return false;
  if (linkedWorktrees(root).some((t) => t.branch === branch)) return false;
  return tryGit(root, ['rev-list', '--count', ref, '--not', `--exclude=${ref}`, '--all']) === '0';
}

// Remove the reviewer worktrees this run collected from, and their branches
// when disposable. Only linked worktrees of the repository that hold a
// reviewer's output are touched; never the user's own checkout.
function cmdCleanup(flags) {
  const run = runPaths(flags);
  const root = run.context.repoRoot;
  const removed = [];
  const kept = [];
  const entries = fs.existsSync(run.reviewers) ? fs.readdirSync(run.reviewers).sort() : [];
  for (const entry of entries) {
    const record = optionalJson(path.join(run.reviewers, entry, 'worktree.json'));
    if (!record || !fs.existsSync(record.worktree)) continue;
    const worktree = real(record.worktree);
    const [main, ...linked] = linkedWorktrees(root);
    const isReviewerTree = linked.some((t) => t.path === worktree) && worktree !== main.path
      && fs.existsSync(path.join(worktree, REVIEW_DIR, 'result.json'));
    if (!isReviewerTree) {
      kept.push({ reviewer: entry, worktree, reason: 'not a linked reviewer worktree of this repository' });
      continue;
    }
    git(root, ['worktree', 'remove', '--force', worktree]);
    const item = { reviewer: entry, worktree, branch: null };
    if (record.branch && disposableBranch(root, record.branch)) {
      git(root, ['branch', '-D', record.branch]);
      item.branch = record.branch;
    } else if (record.branch) {
      kept.push({ reviewer: entry, branch: record.branch, reason: 'checked out elsewhere or holds commits no other ref has' });
    }
    removed.push(item);
  }
  tryGit(root, ['worktree', 'prune']);
  out({ ok: true, removed, kept });
}

function cmdScore(flags) {
  const cases = readJson(path.resolve(requireFlag(flags, 'cases')));
  const actual = readJson(path.resolve(requireFlag(flags, 'actual')));
  const result = decide.score(Array.isArray(cases) ? cases : cases.cases || [], actual);
  out(result);
  if (!result.pass) process.exitCode = 1;
}

async function main(argv) {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'args': return cmdArgs();
      case 'init': return cmdInit(parseFlags(rest));
      case 'repos': return cmdRepos(parseFlags(rest, ['repo']));
      case 'fetch': return await cmdFetch(parseFlags(rest));
      case 'seal': return cmdSeal(parseFlags(rest));
      case 'verify': return cmdVerify(parseFlags(rest));
      case 'validate': return cmdValidate(parseFlags(rest));
      case 'collect': return cmdCollect(parseFlags(rest));
      case 'aggregate': return cmdAggregate(parseFlags(rest, ['contradiction']));
      case 'linear-plan': return await cmdLinearPlan(parseFlags(rest));
      case 'publish': return await cmdPublish(parseFlags(rest));
      case 'handoff': return cmdHandoff(parseFlags(rest));
      case 'cleanup': return cmdCleanup(parseFlags(rest));
      case 'score': return cmdScore(parseFlags(rest));
      default: throw new Stop(2, `unknown command ${command || '(none)'}; see the header of ${__filename}`);
    }
  } catch (e) {
    out({ ok: false, error: e.message, ...(e instanceof Stop ? e.extra : {}) });
    process.exitCode = e instanceof Stop ? e.code : 1;
  }
}

main(process.argv.slice(2));
