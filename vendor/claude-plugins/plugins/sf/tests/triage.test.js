'use strict';
// Tests for the sf:triage helpers: argument guards, reviewer result
// validation, verdicts and aggregation (including UNCERTAIN checks and conflicting
// evidence), adjudicated eval cases and scoring, comment templates, the
// idempotent Linear plan and labels, the CLI's run, package, reviewer
// collection, and worktree cleanup, and the Linear API capture and publish
// against a fake Linear.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const h = require('./helpers');
const decide = require(path.join(h.TRIAGE_DIR, 'scripts', 'lib', 'decide.js'));
const linear = require(path.join(h.TRIAGE_DIR, 'scripts', 'lib', 'linear.js'));
const linearApi = require(path.join(h.TRIAGE_DIR, 'scripts', 'lib', 'linear-api.js'));
const { API_URL, createFakeLinear } = require('./fake-linear');

const POLICY_RULES = decide.parsePolicyRules(
  fs.readFileSync(path.join(h.TRIAGE_DIR, 'references', 'worth-fixing-policy.md'), 'utf8'),
);
const ADJUDICATED = JSON.parse(fs.readFileSync(path.join(h.TRIAGE_DIR, 'evals', 'adjudicated.json'), 'utf8')).cases;

const obs = (detail, ref = 'src/a.ts:1') => ({ kind: 'observed', detail, ref });
const miss = (detail) => ({ kind: 'missing', detail });

// A complete, valid ACCEPT result; tests mutate copies of it.
function good(reviewer = 'R1', extra = {}) {
  return {
    schemaVersion: 1,
    reviewer,
    environment: { profile: 'unit', setup: 'ok', detail: '' },
    checks: {
      present: { status: 'YES', summary: 'Path exists.', evidence: [obs('Loop exits early', 'src/a.ts:10')] },
      reproducible: {
        status: 'YES',
        summary: 'Reproduced.',
        evidence: [obs('Assertion failed', 'evidence/out.log')],
        reproduction: { command: 'npm test', expected: 'Three rows', observed: 'One row', artifacts: ['evidence/repro.test.js'] },
      },
      worthFixing: { status: 'YES', summary: 'Data loss.', rules: ['WF-Y1'], evidence: [obs('Rows not persisted')] },
    },
    acceptanceCriteria: ['npm test shows three rows.', 'A failed save shows an error.'],
    openQuestions: [],
    ...extra,
  };
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function validate(result, ctx = {}) {
  return decide.validateResult(result, { policyRules: POLICY_RULES, ...ctx });
}

function entry(result) {
  return { reviewer: result.reviewer, result, validation: validate(result, { reviewer: result.reviewer }) };
}

function rejectFixed(reviewer) {
  const r = good(reviewer);
  r.environment = { profile: 'unit', setup: 'not_started', detail: '' };
  r.checks.present = { status: 'NO', basis: 'already-fixed', summary: 'Fixed by abc123.', evidence: [obs('Guard added in abc123')] };
  r.checks.reproducible = { status: 'SKIPPED' };
  r.checks.worthFixing = { status: 'SKIPPED' };
  return r;
}

function setupFailed(reviewer) {
  const r = good(reviewer);
  r.environment = { profile: 'unit', setup: 'failed', detail: 'pnpm install failed: ENOTFOUND' };
  r.checks.reproducible = {
    status: 'UNCERTAIN',
    summary: 'No runtime.',
    evidence: [obs('pnpm install exited 1: ENOTFOUND', 'evidence/setup.log'), miss('A working install of the unit profile')],
  };
  return r;
}

// ---------------------------------------------------------------- arguments

test('args: defaults, issue forms, --reviewers forms, --fix, --dry-run, and --no-runbook', () => {
  assert.deepStrictEqual(decide.parseTriageArgs(''), { ok: true, issue: null, reviewers: 3, fix: false, dryRun: false, noRunbook: false });
  assert.deepStrictEqual(decide.parseTriageArgs('  \n'), { ok: true, issue: null, reviewers: 3, fix: false, dryRun: false, noRunbook: false });
  assert.strictEqual(decide.parseTriageArgs('ENG-123').issue, 'ENG-123');
  assert.deepStrictEqual(decide.parseTriageArgs('eng-42 --reviewers 5 --fix'), { ok: true, issue: 'ENG-42', reviewers: 5, fix: true, dryRun: false, noRunbook: false });
  const url = decide.parseTriageArgs('--reviewers=2 https://linear.app/acme/issue/WAL-7/export-drops-rows');
  assert.deepStrictEqual(url, { ok: true, issue: 'WAL-7', reviewers: 2, fix: false, dryRun: false, noRunbook: false });
  assert.deepStrictEqual(decide.parseTriageArgs('--dry-run ENG-5'), { ok: true, issue: 'ENG-5', reviewers: 3, fix: false, dryRun: true, noRunbook: false });
  assert.deepStrictEqual(
    decide.parseTriageArgs('ZKM-914 --dry-run --no-runbook'),
    { ok: true, issue: 'ZKM-914', reviewers: 3, fix: false, dryRun: true, noRunbook: true },
  );
  assert.strictEqual(decide.parseTriageArgs('--reviewers 1').reviewers, 1);
});

test('args: invalid input is a concise usage error', () => {
  const bad = [
    '--reviewers 0',
    '--reviewers -1',
    '--reviewers 1.5',
    '--reviewers abc',
    '--reviewers',
    '--reviewers=',
    '--reviewers=03',
    '--reviewers 2 --reviewers 3',
    '--fix --fix',
    '--dry-run --dry-run',
    '--no-runbook --no-runbook',
    'ENG-1 --fix --dry-run',
    '--dry-run=true',
    '--force',
    'ENG-1 ENG-2',
    'fix the login bug',
    'ENG-0',
    'https://example.com/issue/ENG-1',
  ];
  for (const raw of bad) {
    const r = decide.parseTriageArgs(raw);
    assert.strictEqual(r.ok, false, raw);
    assert.ok(r.error.includes('usage: /sf:triage'), raw);
    assert.ok(!r.error.includes('\n'), raw);
  }
});

test('args CLI: reads stdin, exits 2 with JSON on usage errors', () => {
  const okRun = h.runTriage(['args'], { stdin: 'ENG-9 --fix\n' });
  assert.strictEqual(okRun.status, 0);
  assert.deepStrictEqual(okRun.json, { ok: true, issue: 'ENG-9', reviewers: 3, fix: true, dryRun: false, noRunbook: false, linearApi: false });
  assert.strictEqual(h.runTriage(['args'], { stdin: 'ENG-9\n', env: API_ENV }).json.linearApi, true);
  const badRun = h.runTriage(['args'], { stdin: '--reviewers 0\n' });
  assert.strictEqual(badRun.status, 2);
  assert.strictEqual(badRun.json.ok, false);
  assert.match(badRun.json.error, /positive integer/);
});

// --------------------------------------------------------------- validation

test('validate: a complete all-YES result is valid and ACCEPT', () => {
  const v = validate(good());
  assert.deepStrictEqual(v.errors, []);
  assert.strictEqual(v.verdict, 'ACCEPT');
});

test('validate: every check that ran needs observed evidence; UNCERTAIN also needs missing evidence', () => {
  const yes = good();
  yes.checks.present.evidence = [{ kind: 'inferred', detail: 'Probably here' }];
  assert.ok(validate(yes).errors.some((e) => e.includes('present: YES needs at least one observed')));

  const unknown = setupFailed('R1');
  unknown.checks.reproducible.evidence = [obs('Tried')];
  assert.ok(validate(unknown).errors.some((e) => e.includes('UNCERTAIN needs at least one missing')));

  const unverified = setupFailed('R1');
  unverified.checks.reproducible.evidence = [miss('A working install of the unit profile')];
  assert.ok(validate(unverified).errors.some((e) => e.includes('reproducible: UNCERTAIN needs at least one observed')));

  const badKind = good();
  badKind.checks.present.evidence.push({ kind: 'guessed', detail: 'x' });
  assert.ok(validate(badKind).errors.some((e) => e.includes('evidence[1].kind')));
});

test('validate: ordered checks stop after a decisive NO and SKIPPED only follows one', () => {
  assert.strictEqual(validate(rejectFixed('R1')).verdict, 'REJECT');

  const ranAfterNo = rejectFixed('R1');
  ranAfterNo.checks.reproducible = good().checks.reproducible;
  ranAfterNo.environment = { profile: 'unit', setup: 'ok', detail: '' };
  assert.ok(validate(ranAfterNo).errors.some((e) => e.includes('must be SKIPPED after the decisive NO on present')));

  const skipped = good();
  skipped.checks.reproducible = { status: 'SKIPPED' };
  assert.ok(validate(skipped).errors.some((e) => e.includes('SKIPPED is only allowed after a decisive NO')));

  const noBasis = rejectFixed('R1');
  delete noBasis.checks.present.basis;
  assert.ok(validate(noBasis).errors.some((e) => e.includes('present.basis')));
});

test('validate: check 1 NO bases; out-of-scope cites the declared scope and other gives one sentence', () => {
  const withBasis = (basis, extra = {}) => {
    const r = rejectFixed('R1');
    Object.assign(r.checks.present, { basis }, extra);
    return r;
  };
  for (const basis of ['not-found', 'already-fixed', 'code-unreachable', 'out-of-scope']) {
    assert.deepStrictEqual(validate(withBasis(basis)).errors, [], basis);
  }
  for (const old of ['absent', 'fixed', 'unreachable']) assert.ok(validate(withBasis(old)).errors.some((e) => e.includes('present.basis must be one of not-found|already-fixed|code-unreachable|out-of-scope|other')));

  const uncited = withBasis('out-of-scope', { evidence: [{ kind: 'observed', detail: 'The trust assumptions exclude a malicious sequencer' }] });
  assert.ok(validate(uncited).errors.some((e) => e.includes('out-of-scope needs an observed evidence item whose ref')));

  const reason = 'The reporter set maxRows to 100, and the export honours it as documented.';
  assert.deepStrictEqual(validate(withBasis('other', { basisReason: reason })).errors, []);
  for (const bad of [undefined, '', 'Two sentences. Not one.', 'No full stop', 'One line\nthen another.']) {
    assert.ok(validate(withBasis('other', { basisReason: bad })).errors.some((e) => e.includes('basisReason must give the reason as one sentence')), String(bad));
  }
  assert.ok(validate(withBasis('already-fixed', { basisReason: reason })).errors.some((e) => e.includes('basisReason is only for basis other')));
  const stray = good();
  stray.checks.worthFixing.basisReason = reason;
  assert.ok(validate(stray).errors.some((e) => e.includes('worthFixing.basisReason is only for a check 1 NO')));
});

test('validate: setup failures make reproduction UNCERTAIN, never YES or NO', () => {
  const v = validate(setupFailed('R1'));
  assert.deepStrictEqual(v.errors, []);
  assert.strictEqual(v.verdict, 'UNCERTAIN');

  const claimsNo = setupFailed('R1');
  claimsNo.checks.reproducible = {
    status: 'NO',
    basis: 'disproved',
    summary: 'Did not happen.',
    evidence: [obs('No error')],
    reproduction: { command: 'x', expected: 'y', observed: 'y' },
  };
  claimsNo.checks.worthFixing = { status: 'SKIPPED' };
  assert.ok(validate(claimsNo).errors.some((e) => e.includes('requires environment.setup ok')));

  const noDetail = setupFailed('R1');
  noDetail.environment.detail = '';
  assert.ok(validate(noDetail).errors.some((e) => e.includes('environment.detail')));

  const notStarted = good();
  notStarted.environment = { profile: 'unit', setup: 'not_started', detail: '' };
  assert.ok(validate(notStarted).errors.some((e) => e.includes('not_started is only allowed')));
});

test('validate: reproduction details and disproved basis are required', () => {
  const noCommand = good();
  delete noCommand.checks.reproducible.reproduction.command;
  assert.ok(validate(noCommand).errors.some((e) => e.includes('reproduction.command')));

  const disproved = good();
  disproved.checks.reproducible = {
    status: 'NO',
    summary: 'Behaviour correct under the reported steps.',
    evidence: [obs('Assertion held')],
    reproduction: { command: 'npm test', expected: 'Three rows', observed: 'Three rows' },
  };
  disproved.checks.worthFixing = { status: 'SKIPPED' };
  assert.ok(validate(disproved).errors.some((e) => e.includes('"disproved"')));
  disproved.checks.reproducible.basis = 'disproved';
  assert.strictEqual(validate(disproved).verdict, 'REJECT');
});

test('validate: all YES needs acceptance criteria; an attempt with setup ok is always recorded', () => {
  const noCriteria = good();
  delete noCriteria.acceptanceCriteria;
  assert.ok(validate(noCriteria).errors.some((e) => e.includes('acceptanceCriteria must list')));
  const blank = good('R1', { acceptanceCriteria: ['Three rows.', ''] });
  assert.ok(validate(blank).errors.some((e) => e.includes('acceptanceCriteria must be an array of strings')));

  const flaky = good();
  flaky.checks.reproducible = {
    status: 'UNCERTAIN',
    summary: 'Failed once in three runs.',
    evidence: [obs('1 of 3 runs dropped rows', 'evidence/runs.log'), miss('A deterministic trigger for the dropped rows')],
  };
  assert.ok(validate(flaky).errors.some((e) => e.includes('reproduction is required for UNCERTAIN')));
  flaky.checks.reproducible.reproduction = { command: 'npm test', expected: 'Three rows', observed: 'One row in one of three runs' };
  const v = validate(flaky);
  assert.deepStrictEqual(v.errors, []);
  assert.strictEqual(v.verdict, 'UNCERTAIN');
});

test('validate: policy rules must exist and match the worth-fixing status', () => {
  const unknownRule = good();
  unknownRule.checks.worthFixing.rules = ['WF-Y9'];
  assert.ok(validate(unknownRule).errors.some((e) => e.includes('WF-Y9, which is not in the policy')));

  const mixedYes = good();
  mixedYes.checks.worthFixing.rules = ['WF-Y1', 'WF-N1'];
  assert.ok(validate(mixedYes).errors.some((e) => e.includes('YES must cite')));

  const noWithY = good();
  noWithY.checks.worthFixing = { status: 'NO', summary: 'x', rules: ['WF-Y5'], evidence: [obs('x')] };
  assert.ok(validate(noWithY).errors.some((e) => e.includes('NO must cite')));

  const uncertain = (rules) => {
    const r = good();
    r.checks.worthFixing = { status: 'UNCERTAIN', summary: 'x', rules, evidence: [obs('x'), miss('Who decides')] };
    return validate(r);
  };
  for (const rules of [[], ['WF-Y1'], ['WF-N1']]) {
    assert.ok(uncertain(rules).errors.some((e) => e.includes('UNCERTAIN must cite')));
  }
  assert.deepStrictEqual(uncertain(['WF-U1']).errors, []);
  assert.deepStrictEqual(uncertain(['WF-Y1', 'WF-N1', 'WF-U2']).errors, []);
});

test('validate: a policy NO rejects despite an unknown reproduction', () => {
  const r = setupFailed('R1');
  r.checks.worthFixing = { status: 'NO', summary: 'Surface removed next week.', rules: ['WF-N2'], evidence: [obs('Decision record', 'links/doc.md')] };
  const v = validate(r);
  assert.deepStrictEqual(v.errors, []);
  assert.strictEqual(v.verdict, 'REJECT');
});

test('validate: run identity must match and non-objects are invalid', () => {
  const ctx = { reviewer: 'R1', runId: 'run-a', commit: 'c1', packageDigest: 'sha256:x' };
  const r = good('R1', { runId: 'run-a', commit: 'c2', packageDigest: 'sha256:x' });
  assert.ok(validate(r, ctx).errors.some((e) => e.startsWith('commit must be')));
  assert.ok(validate(good('R2', { runId: 'run-a', commit: 'c1', packageDigest: 'sha256:x' }), ctx).errors.some((e) => e.startsWith('reviewer must be')));
  assert.strictEqual(validate(null).valid, false);
  assert.strictEqual(validate([]).verdict, 'UNCERTAIN');
});

// -------------------------------------------------------------- aggregation

test('aggregate: unanimous ACCEPT and unanimous consistent REJECT', () => {
  const accept = decide.aggregate([entry(good('R1')), entry(good('R2')), entry(good('R3'))]);
  assert.strictEqual(accept.verdict, 'ACCEPT');
  assert.deepStrictEqual(accept.questions, []);

  const reject = decide.aggregate([entry(rejectFixed('R1')), entry(rejectFixed('R2'))]);
  assert.strictEqual(reject.verdict, 'REJECT');
  assert.deepStrictEqual(reject.reasons, ['R1, R2: Already fixed. Fixed by abc123.']);
});

test('aggregate: mixed verdicts, failed slots, and empty input are UNCERTAIN with reasons and a question', () => {
  const mixed = decide.aggregate([entry(good('R1')), entry(setupFailed('R2'))]);
  assert.strictEqual(mixed.verdict, 'UNCERTAIN');
  assert.ok(mixed.questions.some((q) => q.includes('A working install of the unit profile')));
  assert.deepStrictEqual(mixed.reasons, ['Reviewer verdicts: R1 ACCEPT, R2 UNCERTAIN.', 'Reproducible is UNCERTAIN for R2.']);

  const failed = decide.aggregate([entry(good('R1')), { reviewer: 'R2', problem: 'no result.json' }]);
  assert.strictEqual(failed.verdict, 'UNCERTAIN');
  assert.ok(failed.questions.some((q) => q.includes('R2 produced no valid result (no result.json)')));
  assert.ok(failed.reasons.includes('R2 produced no valid result.'));

  const invalid = good('R2');
  invalid.checks.present.evidence = [];
  const withInvalid = decide.aggregate([entry(good('R1')), entry(invalid)]);
  assert.strictEqual(withInvalid.verdict, 'UNCERTAIN');

  const empty = decide.aggregate([]);
  assert.strictEqual(empty.verdict, 'UNCERTAIN');
  assert.deepStrictEqual(empty.reasons, ['No reviewer produced a result.']);
});

test('aggregate: decisive verdicts keep the reviewers\' open questions', () => {
  const asked = good('R2', { openQuestions: ['Does the nightly export take the same path?'] });
  const accept = decide.aggregate([entry(good('R1')), entry(asked)]);
  assert.strictEqual(accept.verdict, 'ACCEPT');
  assert.deepStrictEqual(accept.questions, ['Does the nightly export take the same path?']);
  assert.deepStrictEqual(accept.reasons, []);
});

test('aggregate: conflicting evidence overrides unanimous verdicts', () => {
  // Both reviewers REJECT, but one says the code is unreachable and the
  // other reached it.
  const unreachable = rejectFixed('R1');
  unreachable.checks.present.basis = 'code-unreachable';
  const policyNo = good('R2');
  policyNo.checks.worthFixing = { status: 'NO', summary: 'No effect.', rules: ['WF-N1'], evidence: [obs('No consumer')] };
  const conflict = decide.aggregate([entry(unreachable), entry(policyNo)]);
  assert.strictEqual(conflict.verdict, 'UNCERTAIN');
  assert.ok(conflict.contradictions[0].includes('Present: R2 found YES but R1 found NO'));
  assert.ok(conflict.questions[0].startsWith('Resolve the contradiction'));
  assert.ok(conflict.reasons.includes("The reviewers' evidence conflicts."));

  const coordinator = decide.aggregate([entry(good('R1')), entry(good('R2'))], ['R1 and R2 observed different row counts for the same command']);
  assert.strictEqual(coordinator.verdict, 'UNCERTAIN');
  assert.ok(coordinator.questions[0].includes('different row counts'));
});

test('aggregate: open questions and duplicate missing facts are merged', () => {
  const a = setupFailed('R1');
  const b = setupFailed('R2');
  b.openQuestions = ['Which tenants use the legacy export?'];
  const result = decide.aggregate([entry(a), entry(b)]);
  assert.deepStrictEqual(result.questions, [
    'Reproducible (R1, R2): A working install of the unit profile',
    'Which tenants use the legacy export?',
  ]);
});

const related = (summary, ...evidence) => ({ summary, evidence: evidence.length ? evidence : [obs(`${summary} seen`, 'src/b.ts:4')] });

test('validate: related findings are optional, need a summary and observed evidence, and never change the verdict', () => {
  assert.strictEqual(validate(good('R1', { relatedFindings: [related('Same loop in the nightly job')] })).verdict, 'ACCEPT');
  const fixed = rejectFixed('R1');
  fixed.relatedFindings = [related('Same loop in the nightly job')];
  assert.deepStrictEqual(validate(fixed).errors, []);
  assert.strictEqual(validate(fixed).verdict, 'REJECT');

  const cases = [
    [{ relatedFindings: 'nightly job' }, 'relatedFindings must be an array'],
    [{ relatedFindings: ['nightly job'] }, 'relatedFindings[0] must be an object with summary and evidence'],
    [{ relatedFindings: [{ evidence: [obs('seen')] }] }, 'relatedFindings[0].summary is required'],
    [{ relatedFindings: [{ summary: 'Nightly job', evidence: [miss('Whether it runs')] }] }, 'relatedFindings[0] needs at least one observed evidence item'],
  ];
  for (const [extra, error] of cases) {
    const v = validate(good('R1', extra));
    assert.strictEqual(v.valid, false, error);
    assert.ok(v.errors.includes(error), `${error}: ${v.errors.join('; ')}`);
  }
});

test('aggregate: related findings are merged across reviewers and are not open questions', () => {
  const r1 = rejectFixed('R1');
  r1.relatedFindings = [related('Same loop in the nightly job')];
  const r2 = rejectFixed('R2');
  r2.relatedFindings = [related('Same loop in the nightly job', obs('Loop at line 9', 'src/nightly.ts:9')), related('Retry in the importer')];
  const decision = decide.aggregate([entry(r1), entry(r2)]);
  assert.strictEqual(decision.verdict, 'REJECT');
  assert.deepStrictEqual(
    decision.relatedFindings.map((f) => [f.summary, f.reviewers]),
    [['Same loop in the nightly job', ['R1', 'R2']], ['Retry in the importer', ['R2']]],
  );
  assert.deepStrictEqual(decision.questions, []);
  assert.deepStrictEqual(decide.aggregate([entry(good('R1'))]).relatedFindings, []);
});

// ------------------------------------------------------ adjudicated examples

test('adjudicated cases: every case reaches its expected verdict', () => {
  assert.ok(ADJUDICATED.length >= 6);
  const actual = {};
  for (const c of ADJUDICATED) {
    const entries = c.reviewerResults.map((r) => ({ reviewer: r.reviewer, result: r, validation: validate(r, { reviewer: r.reviewer }) }));
    for (const e of entries) assert.deepStrictEqual(e.validation.errors, [], `${c.id} ${e.reviewer}`);
    const result = decide.aggregate(entries);
    assert.strictEqual(result.verdict, c.expected, c.id);
    if (result.verdict === 'UNCERTAIN') assert.ok(result.questions.length > 0, c.id);
    actual[c.id] = { verdict: result.verdict, reviewers: entries.map((e) => e.validation.verdict) };
  }
  const s = decide.score(ADJUDICATED, actual);
  assert.strictEqual(s.pass, true);
  assert.strictEqual(s.accuracy, 1);
  // Agreement is informational: SYN-004 is unanimous REJECT yet UNCERTAIN.
  assert.ok(s.reviewerAgreement === 1);
});

test('score: correctness and escalation, not agreement, decide the gate', () => {
  const cases = [
    { id: 'a', expected: 'ACCEPT' },
    { id: 'b', expected: 'REJECT' },
    { id: 'c', expected: 'UNCERTAIN' },
    { id: 'd', expected: 'ACCEPT' },
    { id: 'e', expected: 'REJECT' },
  ];
  const s = decide.score(cases, { a: 'ACCEPT', b: 'ACCEPT', c: { verdict: 'REJECT', reviewers: ['REJECT', 'REJECT'] }, d: 'UNCERTAIN' });
  assert.deepStrictEqual(
    s.rows.map((r) => r.outcome),
    ['correct', 'wrongDecision', 'underEscalation', 'overEscalation', 'missing'],
  );
  assert.strictEqual(s.pass, false);
  assert.strictEqual(s.reviewerAgreement, 1);

  const overOnly = decide.score(cases.slice(0, 1).concat({ id: 'd', expected: 'ACCEPT' }), { a: 'ACCEPT', d: 'UNCERTAIN' });
  assert.strictEqual(overOnly.pass, true);
  assert.strictEqual(overOnly.overEscalation, 1);
});

test('score CLI: non-zero exit when the gate fails', () => {
  const dir = h.mkTmpDir('sf-triage-score-');
  const cases = path.join(dir, 'cases.json');
  const actual = path.join(dir, 'actual.json');
  fs.writeFileSync(cases, JSON.stringify({ cases: [{ id: 'x', expected: 'UNCERTAIN' }] }));
  fs.writeFileSync(actual, JSON.stringify({ x: 'ACCEPT' }));
  const r = h.runTriage(['score', '--cases', cases, '--actual', actual]);
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.json.underEscalation, 1);
});

// ------------------------------------------------------- templates and plan

const CONTEXT = {
  issue: 'ENG-1',
  runId: '20261029T101500Z-a1b2',
  commit: '0123456789abcdef0123456789abcdef01234567',
  branch: 'main',
  runbook: { path: 'docs/triage-runbook.md' },
};

function renderFor(decision) {
  const vars = linear.commentVars({
    context: CONTEXT,
    profile: { name: 'unit' },
    decision,
    sources: [{ ref: 'https://example.com/spec', status: 'unavailable', reason: 'no access' }],
    reproductionBody: 'test("rows", () => {});\n',
    runDir: '.sf-triage/ENG-1/20261029T101500Z-a1b2',
  });
  const template = fs.readFileSync(path.join(h.TRIAGE_DIR, 'templates', linear.templateFile(decision)), 'utf8');
  return linear.commentBody(linear.renderTemplate(template, vars), CONTEXT.runId, decision.verdict);
}

test('templates: each verdict renders completely with matrix, footer, and no placeholders', () => {
  const decisions = {
    ACCEPT: decide.aggregate([entry(good('R1')), entry(good('R2'))]),
    REJECT: decide.aggregate([entry(rejectFixed('R1')), entry(rejectFixed('R2'))]),
    UNCERTAIN: decide.aggregate([entry(good('R1')), entry(setupFailed('R2'))]),
  };
  for (const [verdict, decision] of Object.entries(decisions)) {
    assert.strictEqual(decision.verdict, verdict);
    const body = renderFor(decision);
    assert.ok(!body.includes('{{'), verdict);
    assert.ok(!body.startsWith('<!--'), verdict);
    assert.ok(body.includes('| Reviewer | Present | Reproducible | Worth fixing | Verdict |'), verdict);
    // Both reviewers rejected on check 1, so that REJECT shows Verification
    // instead of a reproduction no one ran.
    const ranRepro = verdict !== 'REJECT';
    for (const section of ['**Expected:**', '**Observed:**', '**Reproduction**']) {
      assert.strictEqual(body.includes(section), ranRepro, `${verdict} ${section}`);
    }
    for (const section of ['**Evidence**', '**Limitations**']) assert.ok(body.includes(section), `${verdict} lacks ${section}`);
    assert.ok(body.includes('**Related findings, not this ticket**\n\nNone.'), verdict);
    assert.strictEqual(body.includes('**Verification**'), !ranRepro, verdict);
    assert.ok(body.includes('Unavailable source: https://example.com/spec (no access)'), verdict);
    assert.deepStrictEqual(linear.parseFooter(body), { runId: CONTEXT.runId, verdict });
    assert.ok(!/[\u2013\u2014]/.test(body), `${verdict} contains an en or em dash`);
  }
  const rejectedFixed = renderFor(decisions.REJECT);
  assert.ok(rejectedFixed.includes('| R1 | NO (already-fixed) | skipped | skipped | REJECT |'));
  assert.ok(rejectedFixed.includes('R1, R2: Already fixed. Fixed by abc123.'));
  assert.ok(rejectedFixed.includes('No reviewer ran a command or test; the rejection rests on what is cited under Evidence.'));
  const uncertain = renderFor(decisions.UNCERTAIN);
  assert.ok(uncertain.includes('A working install of the unit profile'));
  assert.ok(uncertain.includes('Reviewer verdicts: R1 ACCEPT, R2 UNCERTAIN.'));
  const accept = renderFor(decisions.ACCEPT);
  assert.ok(accept.includes('npm test'));
  assert.ok(accept.includes('test("rows", () => {});'));
  assert.ok(accept.includes('**Acceptance criteria**\n\n- npm test shows three rows.\n- A failed save shows an error.'));

  // A disproving run still shows the command that was tried.
  const disproved = good('R1');
  disproved.checks.reproducible = {
    status: 'NO',
    basis: 'disproved',
    summary: 'Three rows, as expected.',
    evidence: [obs('Assertion held', 'evidence/out.log')],
    reproduction: { command: 'npm test -- rows', expected: 'Three rows', observed: 'Three rows' },
  };
  disproved.checks.worthFixing = { status: 'SKIPPED' };
  const rejected = renderFor(decide.aggregate([entry(disproved)]));
  assert.ok(rejected.includes('npm test -- rows'));
  assert.ok(rejected.includes('Attempted by R1; the reported failure was not reproduced.'));
  assert.ok(rejected.includes('Disproved under the reported conditions'));
});

test('templates: a reproduction without a command is not shown as an attempt', () => {
  const noCommand = setupFailed('R1');
  noCommand.checks.reproducible.reproduction = { expected: 'Three rows', observed: 'Not run: the stack is down' };
  assert.deepStrictEqual(validate(noCommand).errors, []);
  const alone = renderFor(decide.aggregate([entry(noCommand), entry(setupFailed('R2'))]));
  assert.ok(alone.includes('No reviewer ran a reproduction.'));
  assert.ok(alone.includes('**Observed:** Not established'));

  const tried = good('R2');
  tried.checks.reproducible = {
    status: 'NO',
    basis: 'disproved',
    summary: 'Three rows, as expected.',
    evidence: [obs('Assertion held', 'evidence/out.log')],
    reproduction: { command: 'npm test -- rows', expected: 'Three rows', observed: 'Three rows' },
  };
  tried.checks.worthFixing = { status: 'SKIPPED' };
  const mixed = renderFor(decide.aggregate([entry(noCommand), entry(tried)]));
  assert.ok(mixed.includes('npm test -- rows'));
  assert.ok(mixed.includes('Attempted by R2; the reported failure was not reproduced.'));
  assert.ok(!mixed.includes('Not run: the stack is down'));
});

// Modeled on ZKM-842: every reviewer finds the bug fixed by the same commit.
// R1 cites a lot of code; only R3 ran a test proving the fix.
function zkm842() {
  const cite = (reviewer, n) => Array.from({ length: n }, (_, i) => obs(`${reviewer} code citation ${i + 1}`, `src/verifier/proof.ts:${10 + i}`));
  const fixedBy = (reviewer, evidence) => {
    const r = rejectFixed(reviewer);
    r.checks.present = { status: 'NO', basis: 'already-fixed', summary: 'Commit 4f2a9c1e rejects the malformed proof before verification.', evidence };
    return r;
  };
  return [
    fixedBy('R1', cite('R1', 12)),
    fixedBy('R2', cite('R2', 4)),
    fixedBy('R3', [
      ...cite('R3', 2),
      obs('5 of 5 tests passed: the malformed proof is rejected with InvalidProof', 'pnpm vitest run evidence/zkm-842.fix.test.ts'),
      obs('Vitest summary: Test Files 1 passed, Tests 5 passed', 'evidence/vitest.log'),
    ]),
  ];
}

test('templates: a REJECT on check 1 shows the executed evidence that decided it (ZKM-842)', () => {
  const decision = decide.aggregate(zkm842().map(entry));
  assert.strictEqual(decision.verdict, 'REJECT');
  assert.strictEqual(linear.templateFile(decision), 'reject-static.md');
  const body = renderFor(decision);
  assert.ok(body.includes('- R3 ran `pnpm vitest run evidence/zkm-842.fix.test.ts`: 5 of 5 tests passed: the malformed proof is rejected with InvalidProof'));
  assert.ok(body.includes('- R3 (`evidence/vitest.log`): Vitest summary: Test Files 1 passed, Tests 5 passed'));
  assert.ok(body.includes('Fix commits cited: `4f2a9c1e` (R1, R2, R3).'));
  for (const gone of ['No reviewer ran a reproduction', 'Not established', 'run record', '**Expected:**', '**Observed:**', '**Reproduction**']) {
    assert.ok(!body.includes(gone), gone);
  }
  // The evidence list takes reviewers in turn instead of filling up with R1,
  // and says how much it left out without pointing anywhere.
  const evidence = body.slice(body.indexOf('**Evidence**'), body.indexOf('**Limitations**'));
  for (const r of ['R1', 'R2', 'R3']) assert.ok(evidence.includes(`- ${r}, Present: ${r} code citation 1 `), r);
  assert.ok(!evidence.includes('5 of 5 tests passed'), 'executed items are not repeated under Evidence');
  assert.ok(evidence.includes('- 8 lower-ranked observed items not shown.'));
});

test('templates: related findings render beside the verdict with their strongest reference (ZKM-1188)', () => {
  const finding = related(
    'A CI test job added after the fix runs actions/checkout@v4 with a repo-read token.',
    obs('Job uses the tag', '.github/workflows/ci-sandbox.yml:248'),
    obs('Sweep matches only that job', 'evidence/sweep.log'),
  );
  const results = ['R1', 'R2'].map((r) => Object.assign(rejectFixed(r), { relatedFindings: [finding] }));
  const decision = decide.aggregate(results.map(entry));
  assert.strictEqual(decision.verdict, 'REJECT');
  const body = renderFor(decision);
  assert.ok(body.includes(
    '**Related findings, not this ticket**\n\n- R1, R2: A CI test job added after the fix runs actions/checkout@v4 with a repo-read token. (`evidence/sweep.log`)',
  ));
});

test('evidence: executed items rank first, then citations, with reviewers taking turns', () => {
  const r2 = good('R2');
  r2.checks.reproducible.evidence = [obs('Assertion failed for R2', 'npm test -- rows')];
  const body = renderFor(decide.aggregate([entry(good('R1')), entry(r2)]));
  const observed = body.slice(body.indexOf('Observed:\n'), body.indexOf('\n\nInferred')).split('\n').slice(1);
  assert.deepStrictEqual(observed, [
    '- R1, Reproducible: Assertion failed (`evidence/out.log`)',
    '- R2, Reproducible: Assertion failed for R2 (`npm test -- rows`)',
    '- R1, R2, Present: Loop exits early (`src/a.ts:10`)',
    '- R1, R2, Worth fixing: Rows not persisted (`src/a.ts:1`)',
  ]);
});

test('templates: unknown placeholders are render errors and the doc comment is stripped', () => {
  assert.throws(() => linear.renderTemplate('Hello {{nope}}', {}), /placeholder without a value: nope/);
  assert.strictEqual(linear.renderTemplate('<!-- doc {{x}} -->\nHi {{x}}', { x: 'there' }), 'Hi there');
});

function stateWith(overrides = {}) {
  return {
    issue: { id: 'ENG-1', status: { name: 'Triage', type: 'triage' }, labels: ['Bug'] },
    comments: [],
    teamStates: [
      { id: 's0', name: 'Backlog', type: 'backlog', position: 0 },
      { id: 's1', name: 'Ready', type: 'unstarted', position: 1 },
      { id: 's2', name: 'Todo', type: 'unstarted', position: 2 },
      { id: 's3', name: 'Duplicate', type: 'canceled', position: 3 },
      { id: 's4', name: 'Canceled', type: 'canceled', position: 4 },
    ],
    teamLabels: ['Bug'],
    ...overrides,
  };
}

test('footer: only the last line marks a triage comment, not a marker quoted earlier', () => {
  const earlier = linear.footer('20261001T000000Z-ffff', 'UNCERTAIN');
  const own = `- R1, Present: the earlier triage comment (${earlier}) asked whether abc123 shipped.\n\n${linear.footer(CONTEXT.runId, 'REJECT')}\n`;
  assert.deepStrictEqual(linear.parseFooter(own), { runId: CONTEXT.runId, verdict: 'REJECT' });
  assert.deepStrictEqual(linear.parseFooter(own.replace(/\n/g, '\r\n') + '  \n'), { runId: CONTEXT.runId, verdict: 'REJECT' });
  const quoteReply = `> Body\n>\n> ${linear.footer(CONTEXT.runId, 'REJECT')}\n\nI disagree.`;
  assert.strictEqual(linear.parseFooter(quoteReply), null);
  assert.strictEqual(linear.parseFooter(`${linear.footer(CONTEXT.runId, 'REJECT')}\nEdited by hand.`), null);

  // A rerun finds its own comment, not the quote-reply listed before it.
  const rerun = linear.planLinearUpdate({
    runId: CONTEXT.runId,
    verdict: 'REJECT',
    labels: [],
    body: own,
    state: stateWith({ comments: [{ id: 'c-human', body: quoteReply }, { id: 'c1', body: own }] }),
  });
  assert.deepStrictEqual(rerun.comment, { action: 'none', id: 'c1' });
});

function plan(
  verdict,
  state,
  runId = CONTEXT.runId,
  body = `Body\n\n${linear.footer(runId, verdict)}\n`,
  labels = verdict === 'UNCERTAIN' ? ['needs-human'] : [],
) {
  return linear.planLinearUpdate({ runId, verdict, labels, body, state });
}

test('linear plan: comment create, none, update, and an idempotent re-plan', () => {
  const body = `Body\n\n${linear.footer(CONTEXT.runId, 'ACCEPT')}\n`;
  const first = plan('ACCEPT', stateWith(), CONTEXT.runId, body);
  assert.strictEqual(first.comment.action, 'create');
  assert.deepStrictEqual(first.state, { action: 'set', name: 'Todo', id: 's2' });

  // State after applying the plan: comment saved, status moved to Todo.
  const after = stateWith({
    issue: { id: 'ENG-1', status: { name: 'Todo', type: 'unstarted' }, labels: ['Bug'] },
    comments: [{ id: 'c1', body: body.trim() + '\n\n' }],
  });
  const again = plan('ACCEPT', after, CONTEXT.runId, body);
  assert.strictEqual(again.comment.action, 'none');
  assert.strictEqual(again.noop, true);

  const edited = plan('ACCEPT', stateWith({ comments: [{ id: 'c1', body: `Old\n\n${linear.footer(CONTEXT.runId, 'ACCEPT')}` }] }), CONTEXT.runId, body);
  assert.deepStrictEqual([edited.comment.action, edited.comment.id], ['update', 'c1']);

  const otherRun = plan('ACCEPT', stateWith({ comments: [{ id: 'c0', body: linear.footer('20261001T000000Z-ffff', 'REJECT') }] }), CONTEXT.runId, body);
  assert.strictEqual(otherRun.comment.action, 'create');
});

test('linear plan: needs-human is created, added, kept, or removed deterministically', () => {
  const create = plan('UNCERTAIN', stateWith());
  assert.deepStrictEqual(create.labels, { create: ['needs-human'], add: ['needs-human'], remove: [] });
  assert.deepStrictEqual(create.state, { action: 'none' });

  const existing = plan('UNCERTAIN', stateWith({ teamLabels: ['Bug', 'Needs-Human'] }));
  assert.deepStrictEqual(existing.labels, { create: [], add: ['Needs-Human'], remove: [] });

  const already = plan('UNCERTAIN', stateWith({ issue: { status: { name: 'Triage', type: 'triage' }, labels: ['needs-human'] } }));
  assert.deepStrictEqual(already.labels, { create: [], add: [], remove: [] });

  const labelled = { status: { name: 'Triage', type: 'triage' }, labels: ['Bug', 'needs-human'] };
  const afterNeedsHuman = plan('ACCEPT', stateWith({
    issue: labelled,
    comments: [{ id: 'c0', body: linear.footer('20261001T000000Z-ffff', 'UNCERTAIN') }],
  }));
  assert.deepStrictEqual(afterNeedsHuman.labels.remove, ['needs-human']);

  const humanApplied = plan('REJECT', stateWith({ issue: labelled }));
  assert.deepStrictEqual(humanApplied.labels.remove, []);
  assert.ok(humanApplied.notes.some((n) => n.includes('needs-human kept')));
});

test('linear plan: REJECT labels each reason; a later verdict removes only labels triage applied', () => {
  const unreachable = rejectFixed('R2');
  unreachable.checks.present.basis = 'code-unreachable';
  assert.deepStrictEqual(linear.verdictLabels(decide.aggregate([entry(rejectFixed('R1')), entry(unreachable)])), ['already-fixed', 'code-unreachable']);
  const policyNo = good('R1');
  policyNo.checks.worthFixing = { status: 'NO', summary: 'No effect.', rules: ['WF-N1'], evidence: [obs('No consumer')] };
  assert.deepStrictEqual(linear.verdictLabels(decide.aggregate([entry(policyNo)])), ['not-worth-fixing']);
  assert.deepStrictEqual(linear.verdictLabels(decide.aggregate([entry(good('R1'))])), []);
  assert.deepStrictEqual(linear.verdictLabels(decide.aggregate([entry(setupFailed('R1'))])), ['needs-human']);

  const scoped = rejectFixed('R1');
  Object.assign(scoped.checks.present, {
    basis: 'out-of-scope',
    summary: 'Needs a malicious sequencer, which TA-2 excludes.',
    evidence: [obs('TA-2: the sequencer is trusted', 'docs/conventions/trust-assumptions.md#ta-2')],
  });
  const other = rejectFixed('R2');
  Object.assign(other.checks.present, {
    basis: 'other',
    basisReason: 'The reporter set maxRows to 100, and the export honours it as documented.',
    summary: 'Rows past maxRows are dropped by design.',
  });
  const declined = decide.aggregate([entry(scoped), entry(other)]);
  assert.deepStrictEqual(linear.verdictLabels(declined), ['out-of-scope', 'rejected-other']);
  const notFound = rejectFixed('R1');
  notFound.checks.present.basis = 'not-found';
  const gone = decide.aggregate([entry(notFound)]);
  assert.deepStrictEqual(linear.verdictLabels(gone), ['not-found']);
  assert.deepStrictEqual(gone.reasons, ['R1: Not present at the assessed commit. Fixed by abc123.']);
  assert.deepStrictEqual(declined.reasons, [
    "R1: Outside the project's declared scope. Needs a malicious sequencer, which TA-2 excludes.",
    'R2: Other reason: The reporter set maxRows to 100, and the export honours it as documented. Rows past maxRows are dropped by design.',
  ]);
  const declinedBody = renderFor(declined);
  assert.ok(declinedBody.includes('**Verification**'));
  assert.ok(declinedBody.includes('| R1 | NO (out-of-scope) | skipped | skipped | REJECT |'));
  assert.ok(declinedBody.includes('| R2 | NO (other) | skipped | skipped | REJECT |'));

  const created = plan('REJECT', stateWith({ teamLabels: ['Bug', 'Already-Fixed'] }), CONTEXT.runId, undefined, ['already-fixed', 'code-unreachable']);
  assert.deepStrictEqual(created.labels, { create: ['code-unreachable'], add: ['Already-Fixed', 'code-unreachable'], remove: [] });

  const rejected = { status: { name: 'Canceled', type: 'canceled' }, labels: ['Bug', 'already-fixed'] };
  const afterReject = plan('ACCEPT', stateWith({
    issue: rejected,
    comments: [{ id: 'c0', body: linear.footer('20261001T000000Z-ffff', 'REJECT') }],
  }));
  assert.deepStrictEqual(afterReject.labels.remove, ['already-fixed']);
  const manual = plan('ACCEPT', stateWith({ issue: rejected }));
  assert.deepStrictEqual(manual.labels.remove, []);
  assert.ok(manual.notes.some((n) => n.includes('already-fixed kept')));
});

test('linear plan: status moves only from Triage, to Todo or Canceled', () => {
  assert.deepStrictEqual(plan('REJECT', stateWith()).state, { action: 'set', name: 'Canceled', id: 's4' });

  const cancelled = stateWith({ teamStates: [{ id: 'x', name: 'Duplicate', type: 'canceled', position: 0 }, { id: 'y', name: 'Cancelled', type: 'canceled', position: 1 }] });
  assert.strictEqual(plan('REJECT', cancelled).state.name, 'Cancelled');

  const noTodo = stateWith({ teamStates: [{ id: 'b', name: 'Planned', type: 'unstarted', position: 2 }, { id: 'a', name: 'Next', type: 'unstarted', position: 1 }] });
  assert.strictEqual(plan('ACCEPT', noTodo).state.name, 'Next');

  const started = plan('ACCEPT', stateWith({ issue: { status: { name: 'In Progress', type: 'started' }, labels: [] } }));
  assert.deepStrictEqual(started.state, { action: 'none' });
  assert.ok(started.notes.some((n) => n.includes('only issues in a Triage state are moved')));

  const missing = plan('REJECT', stateWith({ teamStates: [{ id: 'x', name: 'Duplicate', type: 'canceled' }] }));
  assert.deepStrictEqual(missing.state, { action: 'none' });
});

// ---------------------------------------------------------------------- CLI

function initRun(repo, extra = []) {
  const r = h.runTriage(['init', '--issue', 'eng-1', '--reviewers', '2', ...extra], { cwd: repo });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  return r.json;
}

function fillPackage(pkg) {
  fs.writeFileSync(path.join(pkg, 'issue.json'), JSON.stringify({ identifier: 'ENG-1', title: 'Export drops rows' }));
  fs.writeFileSync(path.join(pkg, 'comments.json'), JSON.stringify([]));
  fs.writeFileSync(path.join(pkg, 'attachments', '1-screenshot.png'), 'png');
  fs.writeFileSync(path.join(pkg, 'sources.json'), JSON.stringify([
    { ref: 'att-1', kind: 'attachment', status: 'included', path: 'attachments/1-screenshot.png' },
    { ref: 'https://example.com/spec', kind: 'url', status: 'unavailable', reason: 'no access' },
  ]));
  fs.writeFileSync(path.join(pkg, 'profile.json'), JSON.stringify({ name: 'unit', reason: 'library only' }));
}

// A reviewer worktree as Claude Code's isolation creates one: a linked
// worktree on its own branch, outside the user's checkout.
function reviewerWorktree(repo, name, commit) {
  const wt = path.join(h.mkTmpDir('sf-triage-wt-'), name);
  h.runGit(repo, ['worktree', 'add', '-q', '-b', `worktree-${name}`, wt, commit]);
  return wt;
}

// What a reviewer leaves in .sf-triage/review/ inside its worktree.
function writeReview(run, wt, reviewer, result, evidence = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(run.packageDir, 'manifest.json'), 'utf8'));
  const full = { ...result, reviewer, runId: run.runId, commit: run.commit, packageDigest: manifest.packageDigest };
  const dir = path.join(wt, '.sf-triage', 'review');
  fs.mkdirSync(path.join(dir, 'evidence'), { recursive: true });
  for (const [name, body] of Object.entries(evidence)) fs.writeFileSync(path.join(dir, 'evidence', name), body);
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(full));
}

function collect(run, reviewer, wt, branch) {
  const r = h.runTriage(['collect', '--run', run.runDir, '--reviewer', reviewer, '--worktree', wt, '--branch', branch]);
  assert.strictEqual(r.status, 0, r.stdout);
  return r.json;
}

test('init: refuses non-repositories, uncommitted changes, and missing runbooks', () => {
  const plain = h.mkTmpDir('sf-triage-plain-');
  const notRepo = h.runTriage(['init', '--issue', 'ENG-1'], { cwd: plain });
  assert.strictEqual(notRepo.status, 3);

  const repo = h.mkRepo();
  h.write(repo, 'README.md', '# changed\n');
  const tracked = h.runTriage(['init', '--issue', 'ENG-1'], { cwd: repo });
  assert.strictEqual(tracked.status, 3);
  assert.match(tracked.json.error, /uncommitted changes/);
  assert.ok(tracked.json.uncommitted.some((l) => l.includes('README.md')));
  h.runGit(repo, ['checkout', '--', 'README.md']);

  h.write(repo, 'scratch.txt', 'x');
  const untracked = h.runTriage(['init', '--issue', 'ENG-1'], { cwd: repo });
  assert.strictEqual(untracked.status, 3);
  assert.ok(untracked.json.uncommitted.some((l) => l.includes('scratch.txt')));

  const bare = h.mkRepo({ runbook: false });
  const none = h.runTriage(['init', '--issue', 'ENG-1'], { cwd: bare });
  assert.strictEqual(none.status, 3);
  assert.match(none.json.error, /No committed triage-runbook\.md/);
  assert.ok(none.json.error.includes('runbook-template.md'));
  assert.ok(none.json.error.includes('--no-runbook'));
  assert.ok(!fs.existsSync(path.join(bare, '.sf-triage')));

  // Uncommitted runbook does not count: triage reads it from HEAD.
  h.write(bare, 'triage-runbook.md', '# draft\n');
  assert.strictEqual(h.runTriage(['init', '--issue', 'ENG-1'], { cwd: bare }).status, 3);
});

test('init: records HEAD without changing the checkout and keeps the tree clean', () => {
  const repo = h.mkRepo();
  const head = h.runGit(repo, ['rev-parse', 'HEAD']).trim();
  const run = initRun(repo);
  assert.strictEqual(run.commit, head);
  assert.strictEqual(run.branch, 'main');
  assert.strictEqual(run.runbook.path, 'docs/triage-runbook.md');
  assert.match(run.runId, /^\d{8}T\d{6}Z-[0-9a-f]{4}$/);
  assert.strictEqual(h.runGit(repo, ['status', '--porcelain']), '');
  assert.strictEqual(h.runGit(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'main');
  for (const f of ['runbook.md', 'reviewer.md', 'policy.md', 'context.json', 'repos.json']) {
    assert.ok(fs.existsSync(path.join(run.packageDir, f)), f);
  }
  assert.ok(fs.readFileSync(path.join(run.packageDir, 'runbook.md'), 'utf8').startsWith('# Triage runbook'));
  const context = JSON.parse(fs.readFileSync(path.join(run.packageDir, 'context.json'), 'utf8'));
  assert.strictEqual(context.issue, 'ENG-1');
  assert.strictEqual(context.reviewers, 2);

  // A second run is not blocked by the first one's files.
  initRun(repo);
});

test('init: --no-runbook runs without a runbook and the comment says so', () => {
  const repo = h.mkRepo({ runbook: false });
  assert.strictEqual(h.runTriage(['init', '--issue', 'ENG-1', '--no-runbook', 'yes'], { cwd: repo }).status, 2);
  assert.strictEqual(h.runTriage(['init', '--issue', 'ENG-1', '--no-runbook', '--runbook', 'x.md'], { cwd: repo }).status, 2);

  const run = initRun(repo, ['--no-runbook']);
  assert.strictEqual(run.runbook, null);
  assert.ok(!fs.existsSync(path.join(run.packageDir, 'runbook.md')));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(run.packageDir, 'context.json'), 'utf8')).runbook, null);

  // A dirty tree still stops the run.
  h.write(repo, 'scratch.txt', 'x');
  assert.strictEqual(h.runTriage(['init', '--issue', 'ENG-1', '--no-runbook'], { cwd: repo }).status, 3);
  fs.rmSync(path.join(repo, 'scratch.txt'));

  fillPackage(run.packageDir);
  assert.strictEqual(h.runTriage(['seal', '--run', run.runDir]).status, 0);
  const digest = JSON.parse(fs.readFileSync(path.join(run.packageDir, 'manifest.json'), 'utf8')).packageDigest;
  for (const reviewer of ['R1', 'R2']) {
    fs.mkdirSync(path.join(run.runDir, 'reviewers', reviewer), { recursive: true });
    const result = { ...rejectFixed(reviewer), runId: run.runId, commit: run.commit, packageDigest: digest };
    fs.writeFileSync(path.join(run.runDir, 'reviewers', reviewer, 'result.json'), JSON.stringify(result));
  }
  const agg = h.runTriage(['aggregate', '--run', run.runDir]);
  assert.strictEqual(agg.status, 0, agg.stdout);
  assert.strictEqual(agg.json.verdict, 'REJECT');
  assert.ok(fs.readFileSync(agg.json.comment, 'utf8').includes('Runbook `none`, profile `unit`.'));
});

test('init: detached HEAD, several runbooks, and an explicit --runbook', () => {
  const repo = h.mkRepo();
  h.write(repo, 'services/api/triage-runbook.md', '# API runbook\n');
  h.commitAll(repo, 'second runbook');
  const several = h.runTriage(['init', '--issue', 'ENG-1'], { cwd: repo });
  assert.strictEqual(several.status, 3);
  assert.match(several.json.error, /Several triage-runbook\.md/);

  h.runGit(repo, ['checkout', '-q', '--detach', 'HEAD']);
  const run = initRun(repo, ['--runbook', 'services/api/triage-runbook.md']);
  assert.strictEqual(run.branch, null);
  assert.strictEqual(fs.readFileSync(path.join(run.packageDir, 'runbook.md'), 'utf8'), '# API runbook\n');
});

test('seal and verify: required files, sources, read-only files, and tamper detection', () => {
  const repo = h.mkRepo();
  const run = initRun(repo);
  const missing = h.runTriage(['seal', '--run', run.runDir]);
  assert.strictEqual(missing.status, 1);
  assert.match(missing.json.error, /issue\.json is missing/);

  fillPackage(run.packageDir);
  fs.writeFileSync(path.join(run.packageDir, 'sources.json'), JSON.stringify([{ ref: 'x', status: 'unavailable' }]));
  assert.match(h.runTriage(['seal', '--run', run.runDir]).json.error, /unavailable but has no reason/);
  fillPackage(run.packageDir);

  const sealed = h.runTriage(['seal', '--run', run.runDir]);
  assert.strictEqual(sealed.status, 0, sealed.stdout);
  assert.match(sealed.json.packageDigest, /^sha256:[0-9a-f]{64}$/);
  assert.deepStrictEqual(sealed.json.unavailable, ['https://example.com/spec']);
  assert.strictEqual(fs.statSync(path.join(run.packageDir, 'issue.json')).mode & 0o222, 0);
  assert.strictEqual(h.runTriage(['seal', '--run', run.runDir]).status, 1);
  assert.strictEqual(h.runTriage(['verify', '--run', run.runDir]).json.ok, true);

  const issue = path.join(run.packageDir, 'issue.json');
  fs.chmodSync(issue, 0o644);
  fs.writeFileSync(issue, '{"title":"edited"}');
  fs.writeFileSync(path.join(run.packageDir, 'links', 'extra.md'), 'x');
  const tampered = h.runTriage(['verify', '--run', run.runDir]);
  assert.strictEqual(tampered.status, 1);
  assert.deepStrictEqual(tampered.json.changed, ['issue.json']);
  assert.deepStrictEqual(tampered.json.added, ['links/extra.md']);
});

test('dry run: recorded at init, the Linear plan is marked read-only, and no handoff', () => {
  const repo = h.mkRepo();
  const plain = initRun(repo);
  assert.strictEqual(plain.dryRun, false);
  assert.strictEqual(h.runTriage(['init', '--issue', 'ENG-1', '--dry-run', 'yes'], { cwd: repo }).status, 2);

  const run = initRun(repo, ['--dry-run']);
  assert.strictEqual(run.dryRun, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(run.packageDir, 'context.json'), 'utf8')).dryRun, true);
  fillPackage(run.packageDir);
  assert.strictEqual(h.runTriage(['seal', '--run', run.runDir]).status, 0);
  const digest = JSON.parse(fs.readFileSync(path.join(run.packageDir, 'manifest.json'), 'utf8')).packageDigest;
  for (const reviewer of ['R1', 'R2']) {
    fs.mkdirSync(path.join(run.runDir, 'reviewers', reviewer), { recursive: true });
    const result = { ...good(), reviewer, runId: run.runId, commit: run.commit, packageDigest: digest };
    fs.writeFileSync(path.join(run.runDir, 'reviewers', reviewer, 'result.json'), JSON.stringify(result));
  }
  assert.strictEqual(h.runTriage(['aggregate', '--run', run.runDir]).json.verdict, 'ACCEPT');

  const stateFile = path.join(run.runDir, 'linear-state.json');
  fs.writeFileSync(stateFile, JSON.stringify(stateWith()));
  const planned = h.runTriage(['linear-plan', '--run', run.runDir, '--state', stateFile]);
  assert.strictEqual(planned.status, 0, planned.stdout);
  assert.strictEqual(planned.json.dryRun, true);
  assert.match(planned.json.notes[0], /^Dry run: Linear stays read-only/);
  assert.strictEqual(planned.json.comment.action, 'create', 'the plan still shows what a real run would do');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(run.runDir, 'linear-plan.json'), 'utf8')).dryRun, true);

  const handoff = h.runTriage(['handoff', '--run', run.runDir, '--comment-url', 'https://linear.app/x']);
  assert.strictEqual(handoff.status, 3);
  assert.match(handoff.json.error, /not available in a dry run/);
});

test('full run: collect, validate, aggregate, linear-plan, handoff, and cleanup', () => {
  const repo = h.mkRepo();
  const api = h.mkRepo({ runbook: false });
  const run = initRun(repo);

  h.write(api, 'dirty.txt', 'x');
  assert.strictEqual(h.runTriage(['repos', '--run', run.runDir, '--repo', `api=${api}`]).status, 3);
  fs.rmSync(path.join(api, 'dirty.txt'));
  const repos = h.runTriage(['repos', '--run', run.runDir, '--repo', `api=${api}`]);
  assert.strictEqual(repos.status, 0, repos.stdout);
  assert.strictEqual(repos.json.repos.length, 2);

  fillPackage(run.packageDir);
  assert.strictEqual(h.runTriage(['seal', '--run', run.runDir]).status, 0);

  const wt1 = reviewerWorktree(repo, 'R1', run.commit);
  const wt2 = reviewerWorktree(repo, 'R2', run.commit);
  const empty = h.runTriage(['collect', '--run', run.runDir, '--reviewer', 'R1', '--worktree', wt1]);
  assert.strictEqual(empty.status, 1);
  assert.match(empty.json.error, /left no \.sf-triage\/review\/result\.json/);

  // R1 reproduces; R2 cannot reach the stack. Each validates in its worktree.
  writeReview(run, wt1, 'R1', good(), { 'repro.test.js': 'test("rows", () => {});\n' });
  writeReview(run, wt2, 'R2', setupFailed());
  const selfCheck = h.runTriage(
    ['validate', '--run', run.runDir, '--reviewer', 'R1', '--result', path.join('.sf-triage', 'review', 'result.json')],
    { cwd: wt1 },
  );
  assert.strictEqual(selfCheck.status, 0, selfCheck.stdout);
  assert.strictEqual(selfCheck.json.verdict, 'ACCEPT');

  const notCollected = h.runTriage(['validate', '--run', run.runDir, '--reviewer', 'R1']);
  assert.strictEqual(notCollected.status, 1);
  assert.deepStrictEqual(notCollected.json.errors, ['no result.json']);
  assert.strictEqual(h.runTriage(['validate', '--run', run.runDir, '--reviewer', 'R3']).status, 2);

  assert.strictEqual(collect(run, 'R1', wt1, 'worktree-R1').onPinnedCommit, true);
  assert.strictEqual(collect(run, 'R2', wt2, 'worktree-R2').onPinnedCommit, true);
  assert.ok(fs.existsSync(path.join(run.runDir, 'reviewers', 'R1', 'evidence', 'repro.test.js')));
  // The user's checkout is untouched and still clean.
  assert.strictEqual(h.runGit(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'main');
  assert.strictEqual(h.runGit(repo, ['status', '--porcelain']), '');

  fs.writeFileSync(path.join(run.runDir, 'stack.json'), JSON.stringify({ status: 'failed', detail: 'docker compose up exited 1' }));
  const uncertain = h.runTriage(['aggregate', '--run', run.runDir]);
  assert.strictEqual(uncertain.status, 0, uncertain.stdout);
  assert.strictEqual(uncertain.json.verdict, 'UNCERTAIN');
  assert.deepStrictEqual(uncertain.json.labels, ['needs-human']);
  assert.ok(fs.readFileSync(uncertain.json.comment, 'utf8').includes('Shared local stack failed: docker compose up exited 1'));
  assert.strictEqual(h.runTriage(['handoff', '--run', run.runDir, '--comment-url', 'https://linear.app/x']).status, 3);

  // R2 fixes its result in the same worktree and is collected again.
  writeReview(run, wt2, 'R2', good());
  collect(run, 'R2', wt2, 'worktree-R2');
  assert.ok(!fs.existsSync(path.join(run.runDir, 'reviewers', 'R2.attempt-1')));
  fs.writeFileSync(path.join(run.runDir, 'stack.json'), JSON.stringify({ status: 'ok', detail: '' }));

  // Both reproduce: ACCEPT, unless the coordinator records a contradiction.
  const contradiction = h.runTriage(['aggregate', '--run', run.runDir, '--contradiction', 'R1 and R2 saw different row counts']);
  assert.strictEqual(contradiction.json.verdict, 'UNCERTAIN');
  const accepted = h.runTriage(['aggregate', '--run', run.runDir]);
  assert.strictEqual(accepted.json.verdict, 'ACCEPT');
  assert.deepStrictEqual(accepted.json.labels, []);
  const comment = fs.readFileSync(accepted.json.comment, 'utf8');
  assert.deepStrictEqual(linear.parseFooter(comment), { runId: run.runId, verdict: 'ACCEPT' });
  assert.ok(comment.includes('test("rows", () => {});'), 'single short reproduction file is quoted');
  assert.ok(comment.includes(run.commit.slice(0, 12)));
  assert.ok(comment.includes('- npm test shows three rows.'));
  assert.ok(!comment.includes('Shared local stack'));

  const stateFile = path.join(run.runDir, 'linear-state.json');
  fs.writeFileSync(stateFile, JSON.stringify(stateWith()));
  const planned = h.runTriage(['linear-plan', '--run', run.runDir, '--state', stateFile]);
  assert.strictEqual(planned.status, 0, planned.stdout);
  assert.strictEqual(planned.json.comment.action, 'create');
  assert.strictEqual(planned.json.dryRun, false);
  assert.deepStrictEqual(planned.json.state, { action: 'set', name: 'Todo', id: 's2' });
  assert.deepStrictEqual(planned.json.labels, { create: [], add: [], remove: [] });
  const saved = JSON.parse(fs.readFileSync(path.join(run.runDir, 'linear-plan.json'), 'utf8'));
  assert.strictEqual(saved.comment.body, comment);

  const handoff = h.runTriage(['handoff', '--run', run.runDir, '--comment-url', 'https://linear.app/acme/issue/ENG-1#comment-1']);
  assert.strictEqual(handoff.status, 0, handoff.stdout);
  assert.strictEqual(handoff.json.reproduction.reviewer, 'R1');
  assert.strictEqual(handoff.json.reproduction.command, 'npm test');
  assert.deepStrictEqual(handoff.json.acceptanceCriteria, good().acceptanceCriteria);
  assert.deepStrictEqual(handoff.json.reproduction.artifacts, [path.join(run.runDir, 'reviewers', 'R1', 'evidence', 'repro.test.js')]);
  assert.strictEqual(handoff.json.reproductions.length, 2);
  assert.ok(fs.existsSync(path.join(run.runDir, 'handoff.json')));

  // A relaunched R2 whose worktree is off the pinned commit: the earlier
  // attempt is kept and the new result does not count.
  const wt3 = reviewerWorktree(repo, 'r2b', run.commit);
  h.write(wt3, 'later.txt', 'x');
  h.commitAll(wt3, 'later');
  writeReview(run, wt3, 'R2', good());
  assert.strictEqual(collect(run, 'R2', wt3, 'worktree-r2b').onPinnedCommit, false);
  assert.ok(fs.existsSync(path.join(run.runDir, 'reviewers', 'R2.attempt-1', 'result.json')));
  const offCommit = h.runTriage(['validate', '--run', run.runDir, '--reviewer', 'R2']);
  assert.strictEqual(offCommit.status, 1);
  assert.match(offCommit.json.errors[0], /not the pinned commit/);

  // A package changed after sealing blocks aggregation.
  const issue = path.join(run.packageDir, 'issue.json');
  fs.chmodSync(issue, 0o644);
  fs.writeFileSync(issue, '{}');
  const blocked = h.runTriage(['aggregate', '--run', run.runDir]);
  assert.strictEqual(blocked.status, 1);
  assert.match(blocked.json.error, /changed after sealing/);

  // A recorded worktree that holds no review output is never removed.
  const userTree = path.join(h.mkTmpDir('sf-triage-user-'), 'feature');
  h.runGit(repo, ['worktree', 'add', '-q', '-b', 'feature', userTree, run.commit]);
  fs.mkdirSync(path.join(run.runDir, 'reviewers', 'R9.attempt-1'));
  fs.writeFileSync(path.join(run.runDir, 'reviewers', 'R9.attempt-1', 'worktree.json'), JSON.stringify({ worktree: userTree, branch: 'feature' }));

  const cleaned = h.runTriage(['cleanup', '--run', run.runDir]);
  assert.strictEqual(cleaned.status, 0, cleaned.stdout);
  assert.deepStrictEqual(cleaned.json.removed.map((r) => [r.reviewer, r.branch]), [
    ['R1', 'worktree-R1'],
    ['R2', null],
    ['R2.attempt-1', 'worktree-R2'],
  ]);
  assert.deepStrictEqual(cleaned.json.kept.map((k) => k.branch || k.worktree), ['worktree-r2b', userTree]);
  const trees = h.runGit(repo, ['worktree', 'list', '--porcelain']);
  assert.ok(!trees.includes(wt1) && !trees.includes(wt2) && !trees.includes(wt3));
  assert.ok(trees.includes(userTree));
  const branches = h.runGit(repo, ['branch', '--format=%(refname:short)']).trim().split('\n').sort();
  assert.deepStrictEqual(branches, ['feature', 'main', 'worktree-r2b']);
  assert.ok(fs.existsSync(path.join(run.runDir, 'reviewers', 'R1', 'result.json')), 'results are kept');
});

// --------------------------------------------------------------- Linear API

const API_ENV = { LINEAR_API_KEY: 'lin_api_test' };
const UPLOAD = (n) => `https://uploads.linear.app/acme/${n}/file`;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// ENG-1 with every kind of source: two pages of attachments, files in the
// description and a comment, related, duplicate, blocking, parent, and
// mentioned issues, a PR attachment, and a docs link.
function linearDb(overrides = {}) {
  const team = { id: 'team-1', key: 'ENG', name: 'Engineering' };
  const states = [
    { id: 'st-triage', name: 'Triage', type: 'triage', position: 0 },
    { id: 'st-todo', name: 'Todo', type: 'unstarted', position: 1 },
    { id: 'st-dup', name: 'Duplicate', type: 'canceled', position: 2 },
    { id: 'st-canceled', name: 'Canceled', type: 'canceled', position: 3 },
  ];
  const issue = (identifier, extra = {}) => ({
    id: `uuid-${identifier}`,
    identifier,
    title: `${identifier} title`,
    description: `${identifier} description`,
    url: `https://linear.app/acme/issue/${identifier}/slug`,
    priority: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-02T00:00:00.000Z',
    state: states[0],
    team,
    labels: [{ id: 'label-bug', name: 'Bug' }],
    parent: null,
    comments: [],
    relations: [],
    inverseRelations: [],
    attachments: [],
    ...extra,
  });
  const comment = (n, body) => ({
    id: `c${n}`,
    body,
    createdAt: `2026-10-0${n}T00:00:00.000Z`,
    user: { id: 'u1', name: 'Ada', displayName: 'ada' },
    parent: null,
  });
  return {
    issues: {
      'ENG-1': issue('ENG-1', {
        description: `Export drops rows.\n\n![rows.png](${UPLOAD(1)})\n\nSee https://linear.app/acme/issue/ENG-4/mentioned and https://docs.example.com/export.`,
        parent: 'ENG-5',
        relations: [{ type: 'related', issue: 'ENG-2' }, { type: 'blocks', issue: 'ENG-6' }],
        inverseRelations: [{ type: 'duplicate', issue: 'ENG-3' }],
        attachments: [
          { id: 'att-1', title: 'trace.log', subtitle: null, url: UPLOAD(2), createdAt: '2026-10-01T00:00:00.000Z' },
          { id: 'att-2', title: 'Fix export', subtitle: 'GitHub', url: 'https://github.com/acme/app/pull/42', createdAt: '2026-10-01T00:00:01.000Z' },
          { id: 'att-3', title: 'gone.png', subtitle: null, url: UPLOAD(9), createdAt: '2026-10-01T00:00:02.000Z' },
        ],
        comments: [1, 2, 3, 4, 5].map((n) => comment(n, n === 3 ? `Also crashes: ![crash.png](${UPLOAD(3)})` : `comment ${n}`)),
      }),
      ...Object.fromEntries(['ENG-2', 'ENG-3', 'ENG-4', 'ENG-5', 'ENG-6'].map((id) => [id, issue(id)])),
    },
    teams: { 'team-1': { states, labels: [{ id: 'label-bug', name: 'Bug' }] } },
    workspaceLabels: [{ id: 'label-ws-needs-human', name: 'needs-human' }],
    uploads: { [UPLOAD(1)]: 'png-bytes', [UPLOAD(2)]: 'log-bytes', [UPLOAD(3)]: 'crash-bytes' },
    apiKey: API_ENV.LINEAR_API_KEY,
    ...overrides,
  };
}

function fakeDbFile(db) {
  const file = path.join(h.mkTmpDir('sf-triage-linear-'), 'linear.json');
  fs.writeFileSync(file, JSON.stringify({ calls: [], ...db }));
  return file;
}

const MUTATIONS = ['CommentCreate', 'CommentUpdate', 'LabelCreate', 'IssueUpdate'];

test('linear api: capture reads every page, sorts comments, and downloads only Linear uploads', async () => {
  const fake = createFakeLinear(linearDb());
  const client = linearApi.createClient({ apiKey: 'lin_api_test', fetch: fake.fetch, pageSize: 2 });
  const bundle = await linearApi.captureIssue(client, 'ENG-1');

  // Five comments, returned newest first in pages of two: three requests.
  assert.deepStrictEqual(bundle.comments.map((c) => c.id), ['c1', 'c2', 'c3', 'c4', 'c5']);
  assert.strictEqual(fake.db.calls.filter((c) => c.operationName === 'IssueComments').length, 3);
  assert.strictEqual(fake.db.calls.filter((c) => c.operationName === 'IssueAttachments').length, 2);
  assert.deepStrictEqual(bundle.issue.attachments.nodes.map((a) => a.id), ['att-1', 'att-2', 'att-3']);
  assert.deepStrictEqual(bundle.issue.relations.nodes.map((r) => [r.type, r.relatedIssue.identifier]), [['related', 'ENG-2'], ['blocks', 'ENG-6']]);
  assert.strictEqual(bundle.issue.description, linearDb().issues['ENG-1'].description);

  assert.deepStrictEqual(bundle.files.map((f) => [f.name, f.from, f.data ? String(f.data) : f.error]), [
    ['trace.log', 'attachment', 'log-bytes'],
    ['gone.png', 'attachment', 'download failed: HTTP 404'],
    ['rows.png', 'description', 'png-bytes'],
    ['crash.png', 'comment c3', 'crash-bytes'],
  ]);
  // Related, duplicate, parent, and mentioned issues; a blocking one is not captured.
  assert.deepStrictEqual(bundle.linked.map((l) => [l.identifier, l.relation]), [
    ['ENG-2', 'related'], ['ENG-3', 'duplicate'], ['ENG-5', 'parent'], ['ENG-4', 'mentioned'],
  ]);
  assert.deepStrictEqual(bundle.external.map((x) => [x.url, x.kind]), [
    ['https://github.com/acme/app/pull/42', 'pr'],
    ['https://docs.example.com/export', 'url'],
  ]);
  // Only the API and Linear's upload host are contacted, never the PR or docs.
  for (const call of fake.db.calls) assert.ok(call.url === API_URL || call.url.startsWith('https://uploads.linear.app/'), call.url);
  assert.ok(fake.db.calls.every((c) => c.auth === 'lin_api_test'));
});

test('fetch: writes the package from the API and seal waits for pending links', () => {
  const repo = h.mkRepo();
  const plain = initRun(repo);
  assert.strictEqual(plain.linearApi, false);
  assert.strictEqual(h.runTriage(['fetch', '--run', plain.runDir, '--issue', 'ENG-1']).status, 3, 'no key');
  // A rejected or malformed key stops triage, and the key is never echoed.
  // Malformed keys meet the real fetch, whose own error would quote them.
  const dbFile = fakeDbFile(linearDb());
  for (const [key, error, fakeLinear] of [
    ['lin_api_wrong', /rejected LINEAR_API_KEY \(HTTP 401\)/, dbFile],
    ['lin_api_two\nhidden', /must not contain line breaks/],
    ['lin_api_two\rhidden', /must not contain line breaks/],
  ]) {
    const refused = h.runTriage(['fetch', '--run', plain.runDir, '--issue', 'ENG-1'], { env: { LINEAR_API_KEY: key }, fakeLinear });
    const output = refused.stdout + refused.stderr;
    assert.strictEqual(refused.status, 3, output);
    assert.match(refused.json.error, error);
    for (const part of key.split(/[\r\n]/)) assert.ok(!output.includes(part), part);
  }

  const run = h.runTriage(['init', '--issue', 'eng-1', '--reviewers', '2'], { cwd: repo, env: API_ENV }).json;
  assert.strictEqual(run.linearApi, true);
  const fetched = h.runTriage(['fetch', '--run', run.runDir, '--issue', 'ENG-1'], { env: API_ENV, fakeLinear: dbFile });
  assert.strictEqual(fetched.status, 0, fetched.stdout + fetched.stderr);
  assert.deepStrictEqual(fetched.json.files, ['attachments/1-trace.log', 'attachments/3-rows.png', 'attachments/4-crash.png']);
  assert.deepStrictEqual(fetched.json.linkedIssues, ['ENG-2', 'ENG-3', 'ENG-5', 'ENG-4']);
  assert.deepStrictEqual(fetched.json.pending.map((p) => p.kind), ['pr', 'url']);

  const pkg = run.packageDir;
  const issue = readJson(path.join(pkg, 'issue.json'));
  assert.strictEqual(issue.description, linearDb().issues['ENG-1'].description);
  assert.strictEqual(issue.inverseRelations.nodes[0].issue.identifier, 'ENG-3');
  assert.deepStrictEqual(readJson(path.join(pkg, 'comments.json')).map((c) => c.id), ['c1', 'c2', 'c3', 'c4', 'c5']);
  assert.strictEqual(fs.readFileSync(path.join(pkg, 'attachments', '4-crash.png'), 'utf8'), 'crash-bytes');
  assert.strictEqual(readJson(path.join(pkg, 'links', 'issue-ENG-5.json')).identifier, 'ENG-5');
  const sources = readJson(path.join(pkg, 'sources.json'));
  assert.deepStrictEqual(sources.map((x) => x.status), ['included', 'unavailable', 'included', 'included', 'included', 'included', 'included', 'included', 'pending', 'pending']);
  assert.strictEqual(sources[1].reason, 'download failed: HTTP 404');
  assert.ok(!readJson(dbFile).calls.some((c) => MUTATIONS.includes(c.operationName)), 'fetch only reads');

  assert.strictEqual(h.runTriage(['fetch', '--run', run.runDir, '--issue', 'ENG-1'], { env: API_ENV, fakeLinear: dbFile }).status, 1, 'no second fetch');
  const pending = h.runTriage(['seal', '--run', run.runDir]);
  assert.strictEqual(pending.status, 1);
  assert.match(pending.json.error, /github\.com\/acme\/app\/pull\/42\) is still pending/);
  fs.writeFileSync(path.join(pkg, 'sources.json'), JSON.stringify(sources.map((x) => (
    x.status === 'pending' ? { ...x, status: 'unavailable', reason: 'not captured in this test' } : x
  ))));
  assert.strictEqual(h.runTriage(['seal', '--run', run.runDir]).status, 0);

  const missing = h.runTriage(['init', '--issue', 'ENG-404'], { cwd: repo }).json;
  const notFound = h.runTriage(['fetch', '--run', missing.runDir, '--issue', 'ENG-404'], { env: API_ENV, fakeLinear: dbFile });
  assert.strictEqual(notFound.status, 3);
  assert.match(notFound.json.error, /not found/i);
});

// A sealed, aggregated run whose two reviewers found the bug fixed: a REJECT
// that wants the already-fixed label and the Canceled status.
function rejectedRun(repo, extra = []) {
  const run = initRun(repo, extra);
  fillPackage(run.packageDir);
  assert.strictEqual(h.runTriage(['seal', '--run', run.runDir]).status, 0);
  const digest = readJson(path.join(run.packageDir, 'manifest.json')).packageDigest;
  for (const reviewer of ['R1', 'R2']) {
    fs.mkdirSync(path.join(run.runDir, 'reviewers', reviewer), { recursive: true });
    const result = { ...rejectFixed(reviewer), runId: run.runId, commit: run.commit, packageDigest: digest };
    fs.writeFileSync(path.join(run.runDir, 'reviewers', reviewer, 'result.json'), JSON.stringify(result));
  }
  assert.strictEqual(h.runTriage(['aggregate', '--run', run.runDir]).json.verdict, 'REJECT');
  return run;
}

function callsSince(dbFile, from) {
  return readJson(dbFile).calls.slice(from).filter((c) => c.operationName);
}

test('publish: comment, footer read-back, labels, then status, and a rerun changes nothing', () => {
  const repo = h.mkRepo();
  const run = rejectedRun(repo);
  const dbFile = fakeDbFile(linearDb());
  assert.strictEqual(h.runTriage(['publish', '--run', run.runDir], { env: API_ENV, fakeLinear: dbFile }).status, 3, 'no plan yet');

  const planned = h.runTriage(['linear-plan', '--run', run.runDir], { env: API_ENV, fakeLinear: dbFile });
  assert.strictEqual(planned.status, 0, planned.stdout);
  assert.strictEqual(planned.json.comment.action, 'create');
  assert.deepStrictEqual(planned.json.labels, { create: ['already-fixed'], add: ['already-fixed'], remove: [] });
  assert.deepStrictEqual(planned.json.state, { action: 'set', name: 'Canceled', id: 'st-canceled' });
  assert.ok(fs.existsSync(path.join(run.runDir, 'linear-state.json')));

  const start = readJson(dbFile).calls.length;
  const published = h.runTriage(['publish', '--run', run.runDir], { env: API_ENV, fakeLinear: dbFile });
  assert.strictEqual(published.status, 0, published.stdout);
  const calls = callsSince(dbFile, start);
  assert.deepStrictEqual(calls.map((c) => c.operationName), [
    'IssueState', 'IssueComments', 'Labels',
    'CommentCreate', 'IssueComments',
    'LabelCreate', 'IssueUpdate', 'IssueUpdate',
    'IssueState',
  ]);
  // Mutations carry only the comment, label IDs, or the state: never
  // priority, assignee, estimate, or description.
  assert.deepStrictEqual(calls.filter((c) => MUTATIONS.includes(c.operationName)).map((c) => Object.keys(c.variables.input).sort()), [
    ['body', 'issueId'], ['name', 'teamId'], ['addedLabelIds', 'removedLabelIds'], ['stateId'],
  ]);
  const record = readJson(path.join(run.runDir, 'publish.json'));
  assert.strictEqual(record.ok, true);
  assert.deepStrictEqual(record.steps, ['comment create', 'footer confirmed', 'labels', 'status Canceled']);
  assert.deepStrictEqual([record.statusBefore, record.statusAfter], ['Triage', 'Canceled']);
  const db = readJson(dbFile);
  assert.deepStrictEqual(db.issues['ENG-1'].labels.map((l) => l.name), ['Bug', 'already-fixed']);
  assert.strictEqual(db.issues['ENG-1'].comments.filter((c) => linear.parseFooter(c.body)).length, 1);

  // A rerun re-plans from fresh state, finds everything applied, and writes nothing.
  const again = readJson(dbFile).calls.length;
  const rerun = h.runTriage(['publish', '--run', run.runDir], { env: API_ENV, fakeLinear: dbFile });
  assert.strictEqual(rerun.status, 0, rerun.stdout);
  assert.ok(!callsSince(dbFile, again).some((c) => MUTATIONS.includes(c.operationName)));
  assert.deepStrictEqual(readJson(path.join(run.runDir, 'publish.json')).steps, ['comment none', 'footer confirmed']);
  assert.strictEqual(readJson(dbFile).issues['ENG-1'].comments.length, 6);
});

test('publish: a dry run sends nothing, no key is a precondition, and a missing footer stops the rest', () => {
  const repo = h.mkRepo();
  const dry = rejectedRun(repo, ['--dry-run']);
  const dbFile = fakeDbFile(linearDb());
  const planned = h.runTriage(['linear-plan', '--run', dry.runDir], { env: API_ENV, fakeLinear: dbFile });
  assert.strictEqual(planned.status, 0, 'a dry run may read the state');
  assert.strictEqual(planned.json.dryRun, true);
  const before = readJson(dbFile).calls.length;
  const refused = h.runTriage(['publish', '--run', dry.runDir], { env: API_ENV, fakeLinear: dbFile });
  assert.strictEqual(refused.status, 3);
  assert.match(refused.json.error, /refuses a dry run/);
  assert.strictEqual(readJson(dbFile).calls.length, before, 'no request at all');
  assert.ok(!fs.existsSync(path.join(dry.runDir, 'publish.json')));

  const run = rejectedRun(repo);
  assert.strictEqual(h.runTriage(['linear-plan', '--run', run.runDir]).status, 2, 'no key and no --state');
  assert.strictEqual(h.runTriage(['linear-plan', '--run', run.runDir], { env: API_ENV, fakeLinear: dbFile }).status, 0);
  const noKey = h.runTriage(['publish', '--run', run.runDir]);
  assert.strictEqual(noKey.status, 3);
  assert.match(noKey.json.error, /LINEAR_API_KEY is not set/);

  // Linear saves the comment without the footer: no label or status change.
  const stripped = fakeDbFile(linearDb({ stripFooter: true }));
  const start = readJson(stripped).calls.length;
  const stopped = h.runTriage(['publish', '--run', run.runDir], { env: API_ENV, fakeLinear: stripped });
  assert.strictEqual(stopped.status, 1);
  assert.match(stopped.json.error, /No comment with the footer "sf:triage run .+, verdict REJECT" was found/);
  const ops = callsSince(stripped, start).map((c) => c.operationName);
  assert.ok(ops.includes('CommentCreate'));
  assert.ok(!ops.includes('LabelCreate') && !ops.includes('IssueUpdate'), ops.join(', '));
  assert.strictEqual(readJson(stripped).issues['ENG-1'].state.name, 'Triage');
  assert.strictEqual(readJson(path.join(run.runDir, 'publish.json')).ok, false);
});
