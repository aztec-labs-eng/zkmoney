'use strict';
// Pure decision rules for sf:triage: argument parsing, reviewer result
// validation, per-reviewer verdicts, aggregation, and eval scoring. No I/O,
// so every rule can be tested directly.

const VERDICTS = ['ACCEPT', 'REJECT', 'UNCERTAIN'];
const STATUSES = ['YES', 'NO', 'UNCERTAIN', 'SKIPPED'];
const CHECKS = ['present', 'reproducible', 'worthFixing'];
const CHECK_LABELS = {
  present: 'Present',
  reproducible: 'Reproducible',
  worthFixing: 'Worth fixing',
};
const EVIDENCE_KINDS = ['observed', 'inferred', 'missing'];
const SETUP_STATES = ['ok', 'failed', 'unavailable', 'not_started'];
const PRESENT_BASES = ['not-found', 'already-fixed', 'code-unreachable', 'out-of-scope', 'other'];
const BASIS_LABELS = {
  'not-found': 'Not present at the assessed commit',
  'already-fixed': 'Already fixed',
  'code-unreachable': 'Code unreachable in every supported configuration',
  'out-of-scope': "Outside the project's declared scope",
  other: 'Other reason',
  disproved: 'Disproved under the reported conditions',
};
const DEFAULT_REVIEWERS = 3;
const USAGE = 'usage: /sf:triage [<issue ID or Linear URL>] [--reviewers N] [--fix | --dry-run] [--no-runbook]';

const ISSUE_ID = /^[A-Za-z][A-Za-z0-9]*-[1-9]\d*$/;
const ISSUE_URL = /^https?:\/\/(?:www\.)?linear\.app\/[^/\s]+\/issue\/([A-Za-z][A-Za-z0-9]*-[1-9]\d*)(?:[/?#]\S*)?$/;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function nonEmpty(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function parseIssueRef(token) {
  if (ISSUE_ID.test(token)) return token.toUpperCase();
  const m = ISSUE_URL.exec(token);
  return m ? m[1].toUpperCase() : null;
}

function usageError(message) {
  return { ok: false, error: `${message}. ${USAGE}` };
}

// Parse the raw /sf:triage argument string. Strict on purpose: anything that
// is not one issue reference, --reviewers N, --fix, --dry-run, or
// --no-runbook is a usage error. A dry run changes nothing, so it cannot be
// combined with --fix.
function parseTriageArgs(raw) {
  const tokens = String(raw || '').trim().split(/\s+/).filter(Boolean);
  let issue = null;
  let reviewers = null;
  let fix = false;
  let dryRun = false;
  let noRunbook = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--fix') {
      if (fix) return usageError('--fix given more than once');
      fix = true;
    } else if (t === '--dry-run') {
      if (dryRun) return usageError('--dry-run given more than once');
      dryRun = true;
    } else if (t === '--no-runbook') {
      if (noRunbook) return usageError('--no-runbook given more than once');
      noRunbook = true;
    } else if (t === '--reviewers' || t.startsWith('--reviewers=')) {
      if (reviewers !== null) return usageError('--reviewers given more than once');
      const value = t === '--reviewers' ? tokens[++i] : t.slice('--reviewers='.length);
      if (value === undefined || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
        const got = value === undefined ? 'nothing' : JSON.stringify(value);
        return usageError(`--reviewers needs a positive integer, got ${got}`);
      }
      reviewers = Number(value);
    } else if (t.startsWith('-')) {
      return usageError(`unknown option ${t}`);
    } else {
      const id = parseIssueRef(t);
      if (!id) return usageError(`not a Linear issue ID or URL: ${t}`);
      if (issue) return usageError('more than one issue given');
      issue = id;
    }
  }
  if (fix && dryRun) return usageError('--fix cannot be combined with --dry-run, which changes nothing');
  return { ok: true, issue, reviewers: reviewers === null ? DEFAULT_REVIEWERS : reviewers, fix, dryRun, noRunbook };
}

// Rule IDs are the WF-* identifiers used as headings in the policy document.
function parsePolicyRules(policyText) {
  const rules = new Set();
  const re = /^#{2,4}\s+(WF-[YNU]\d+)\b/gm;
  let m;
  while ((m = re.exec(String(policyText || ''))) !== null) rules.add(m[1]);
  return rules;
}

function hasEvidence(check, kind) {
  return Array.isArray(check.evidence) && check.evidence.some((e) => isObj(e) && e.kind === kind);
}

function validateEvidence(check, at, err) {
  if (!Array.isArray(check.evidence)) {
    err(`${at}.evidence must be an array`);
    return;
  }
  check.evidence.forEach((e, i) => {
    if (!isObj(e) || !EVIDENCE_KINDS.includes(e.kind)) {
      err(`${at}.evidence[${i}].kind must be one of ${EVIDENCE_KINDS.join('|')}`);
    } else if (!nonEmpty(e.detail)) {
      err(`${at}.evidence[${i}].detail is required`);
    }
  });
}

function validateReproduction(check, at, err) {
  const r = check.reproduction;
  if (!isObj(r)) {
    err(`${at}.reproduction is required for ${check.status} once setup is ok; record the attempt`);
    return;
  }
  for (const key of ['command', 'expected', 'observed']) {
    if (!nonEmpty(r[key])) err(`${at}.reproduction.${key} is required for ${check.status} once setup is ok`);
  }
  if (r.artifacts !== undefined && !(Array.isArray(r.artifacts) && r.artifacts.every(nonEmpty))) {
    err(`${at}.reproduction.artifacts must be an array of paths`);
  }
}

// One sentence: a single line that ends in . ! or ? with no sentence break
// before that.
function isOneSentence(v) {
  if (!nonEmpty(v)) return false;
  const s = v.trim();
  return !/[\r\n]/.test(s) && /[.!?]["')\]]?$/.test(s) && !/[.!?]["')\]]?\s+[A-Z]/.test(s);
}

// Check 1 NO: out-of-scope cites where the project declares its scope, and
// other, the catch-all, gives its reason in one sentence.
function validatePresentBasis(check, at, err) {
  if (!PRESENT_BASES.includes(check.basis)) {
    err(`${at}.basis must be one of ${PRESENT_BASES.join('|')} for NO`);
    return;
  }
  const cited = Array.isArray(check.evidence) && check.evidence.some((e) => isObj(e) && e.kind === 'observed' && nonEmpty(e.ref));
  if (check.basis === 'out-of-scope' && !cited) {
    err(`${at}: basis out-of-scope needs an observed evidence item whose ref cites where the project declares its scope`);
  }
  if (check.basis === 'other') {
    if (!isOneSentence(check.basisReason)) err(`${at}.basisReason must give the reason as one sentence (one line ending in . ! or ?) for basis other`);
  } else if (check.basisReason !== undefined) {
    err(`${at}.basisReason is only for basis other`);
  }
}

// Defects of the same kind outside the reported code. They are reported
// beside the verdict and never change it.
function validateRelatedFindings(findings, err) {
  if (!Array.isArray(findings)) {
    err('relatedFindings must be an array');
    return;
  }
  findings.forEach((f, i) => {
    const at = `relatedFindings[${i}]`;
    if (!isObj(f)) {
      err(`${at} must be an object with summary and evidence`);
      return;
    }
    if (!nonEmpty(f.summary)) err(`${at}.summary is required`);
    validateEvidence(f, at, err);
    if (!hasEvidence(f, 'observed')) err(`${at} needs at least one observed evidence item`);
  });
}

function validateRules(check, at, err, policyRules) {
  const rules = Array.isArray(check.rules) ? check.rules : null;
  if (!rules || !rules.every(nonEmpty)) {
    err(`${at}.rules must be an array of policy rule IDs`);
    return;
  }
  if (policyRules) {
    for (const r of rules) if (!policyRules.has(r)) err(`${at}.rules cites ${r}, which is not in the policy`);
  }
  const kinds = new Set(rules.map((r) => r.slice(0, 4)));
  if (check.status === 'YES' && (!kinds.has('WF-Y') || kinds.has('WF-N') || kinds.has('WF-U'))) {
    err(`${at}: YES must cite at least one WF-Y rule and no WF-N or WF-U rule`);
  }
  if (check.status === 'NO' && (!kinds.has('WF-N') || kinds.has('WF-Y'))) {
    err(`${at}: NO must cite at least one WF-N rule and no WF-Y rule`);
  }
  if (check.status === 'UNCERTAIN' && !kinds.has('WF-U')) {
    err(`${at}: UNCERTAIN must cite at least one WF-U rule`);
  }
}

// Validate a reviewer result against the schema and the ordered-check rules.
// ctx: { reviewer, runId, commit, packageDigest, policyRules: Set }. Context
// fields that are absent are not checked.
function validateResult(result, ctx = {}) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!isObj(result)) return { valid: false, errors: ['result is not a JSON object'], verdict: 'UNCERTAIN' };

  if (result.schemaVersion !== 1) err('schemaVersion must be 1');
  for (const key of ['reviewer', 'runId', 'commit', 'packageDigest']) {
    if (ctx[key] !== undefined && result[key] !== ctx[key]) {
      err(`${key} must be ${JSON.stringify(ctx[key])}, got ${JSON.stringify(result[key])}`);
    }
  }

  const env = result.environment;
  const setupOk = isObj(env) && env.setup === 'ok';
  if (!isObj(env) || !SETUP_STATES.includes(env.setup)) {
    err(`environment.setup must be one of ${SETUP_STATES.join('|')}`);
  } else if ((env.setup === 'failed' || env.setup === 'unavailable') && !nonEmpty(env.detail)) {
    err('environment.detail must explain why setup is not ok');
  }

  if (!isObj(result.checks)) {
    err('checks is required');
    return { valid: false, errors, verdict: 'UNCERTAIN' };
  }

  let decisiveNo = null;
  for (const name of CHECKS) {
    const c = result.checks[name];
    const at = `checks.${name}`;
    if (!isObj(c)) {
      err(`${at} is required`);
      continue;
    }
    if (!STATUSES.includes(c.status)) {
      err(`${at}.status must be one of ${STATUSES.join('|')}`);
      continue;
    }
    if (decisiveNo) {
      if (c.status !== 'SKIPPED') err(`${at}.status must be SKIPPED after the decisive NO on ${decisiveNo}`);
      continue;
    }
    if (c.status === 'SKIPPED') {
      err(`${at}.status SKIPPED is only allowed after a decisive NO on an earlier check`);
      continue;
    }
    if (!nonEmpty(c.summary)) err(`${at}.summary is required`);
    validateEvidence(c, at, err);
    // Every check that ran carries verification evidence, whatever its outcome.
    if (!hasEvidence(c, 'observed')) {
      err(`${at}: ${c.status} needs at least one observed evidence item (what you verified or tried)`);
    }
    if (c.status === 'UNCERTAIN' && !hasEvidence(c, 'missing')) {
      err(`${at}: UNCERTAIN needs at least one missing evidence item naming the exact missing fact`);
    }

    if (name === 'present' && c.status === 'NO') {
      validatePresentBasis(c, at, err);
    } else if (c.basisReason !== undefined) {
      err(`${at}.basisReason is only for a check 1 NO with basis other`);
    }
    if (name === 'reproducible' && (c.status === 'YES' || c.status === 'NO')) {
      if (!setupOk) err(`${at}: ${c.status} requires environment.setup ok; a setup that is not ok makes reproduction UNCERTAIN`);
      validateReproduction(c, at, err);
      if (c.status === 'NO' && c.basis !== 'disproved') err(`${at}.basis must be "disproved" for NO`);
    } else if (name === 'reproducible' && setupOk) {
      validateReproduction(c, at, err);
    }
    if (name === 'worthFixing') validateRules(c, at, err, ctx.policyRules);

    if (c.status === 'NO') decisiveNo = name;
  }

  if (isObj(env) && env.setup === 'not_started' && isObj(result.checks.reproducible) && result.checks.reproducible.status !== 'SKIPPED') {
    err('environment.setup not_started is only allowed when reproducible is SKIPPED');
  }

  if (result.openQuestions !== undefined && !(Array.isArray(result.openQuestions) && result.openQuestions.every(nonEmpty))) {
    err('openQuestions must be an array of strings');
  }
  if (result.relatedFindings !== undefined) validateRelatedFindings(result.relatedFindings, err);

  const criteria = result.acceptanceCriteria;
  const allYes = CHECKS.every((n) => isObj(result.checks[n]) && result.checks[n].status === 'YES');
  if (allYes && !(Array.isArray(criteria) && criteria.length > 0)) {
    err('acceptanceCriteria must list what a fix has to achieve when every check is YES');
  }
  if (criteria !== undefined && !(Array.isArray(criteria) && criteria.every(nonEmpty))) {
    err('acceptanceCriteria must be an array of strings');
  }

  const valid = errors.length === 0;
  return { valid, errors, verdict: valid ? reviewerVerdict(result) : 'UNCERTAIN' };
}

// Only meaningful for a result that passed validateResult.
function reviewerVerdict(result) {
  const statuses = CHECKS.map((n) => result.checks[n].status);
  if (statuses.includes('NO')) return 'REJECT';
  if (statuses.every((s) => s === 'YES')) return 'ACCEPT';
  return 'UNCERTAIN';
}

function rejectReason(result) {
  for (const name of CHECKS) {
    const c = result.checks[name];
    if (c.status !== 'NO') continue;
    if (name === 'worthFixing') return `Not worth fixing (${c.rules.join(', ')}). ${c.summary.trim()}`;
    if (c.basis === 'other') return `${BASIS_LABELS.other}: ${c.basisReason.trim()} ${c.summary.trim()}`;
    return `${BASIS_LABELS[c.basis]}. ${c.summary.trim()}`;
  }
  return null;
}

// Identical reasons from several reviewers are listed once.
function rejectReasons(slots) {
  const grouped = new Map();
  for (const s of slots) {
    const reason = rejectReason(s.result);
    if (!grouped.has(reason)) grouped.set(reason, []);
    grouped.get(reason).push(s.reviewer);
  }
  return [...grouped].map(([reason, reviewers]) => `${reviewers.join(', ')}: ${reason}`);
}

// Why the reviewers did not settle the issue; the questions say what would.
function uncertainReasons(slots, contradictions) {
  if (!slots.length) return ['No reviewer produced a result.'];
  const reasons = [`Reviewer verdicts: ${slots.map((s) => `${s.reviewer} ${s.verdict}`).join(', ')}.`];
  if (contradictions.length) reasons.push("The reviewers' evidence conflicts.");
  const invalid = slots.filter((s) => !s.valid).map((s) => s.reviewer);
  if (invalid.length) reasons.push(`${invalid.join(', ')} produced no valid result.`);
  for (const name of CHECKS) {
    const uncertain = slots.filter((s) => s.valid && s.result.checks[name].status === 'UNCERTAIN').map((s) => s.reviewer);
    if (uncertain.length) reasons.push(`${CHECK_LABELS[name]} is UNCERTAIN for ${uncertain.join(', ')}.`);
  }
  return reasons;
}

function openQuestions(slots) {
  const open = new Set();
  for (const s of slots) {
    if (s.valid && Array.isArray(s.result.openQuestions)) for (const q of s.result.openQuestions) open.add(q.trim());
  }
  return [...open];
}

// Identical findings from several reviewers are listed once.
function relatedFindings(slots) {
  const bySummary = new Map();
  for (const s of slots) {
    if (!s.valid || !Array.isArray(s.result.relatedFindings)) continue;
    for (const f of s.result.relatedFindings) {
      const summary = f.summary.trim();
      if (!bySummary.has(summary)) bySummary.set(summary, { summary, evidence: f.evidence, reviewers: [] });
      bySummary.get(summary).reviewers.push(s.reviewer);
    }
  }
  return [...bySummary.values()];
}

function unresolvedQuestions(slots, contradictions) {
  const questions = contradictions.map((c) => `Resolve the contradiction: ${c}`);
  for (const s of slots) {
    if (!s.valid) questions.push(`Reviewer ${s.reviewer} produced no valid result (${s.problem}); its checks are unanswered.`);
  }
  const missing = new Map();
  for (const s of slots) {
    if (!s.valid) continue;
    for (const name of CHECKS) {
      const c = s.result.checks[name];
      if (c.status !== 'UNCERTAIN') continue;
      for (const e of c.evidence) {
        if (e.kind !== 'missing') continue;
        const key = `${name}\u0000${e.detail.trim()}`;
        if (!missing.has(key)) missing.set(key, { name, detail: e.detail.trim(), reviewers: [] });
        missing.get(key).reviewers.push(s.reviewer);
      }
    }
  }
  for (const m of missing.values()) {
    questions.push(`${CHECK_LABELS[m.name]} (${m.reviewers.join(', ')}): ${m.detail}`);
  }
  questions.push(...openQuestions(slots));
  if (questions.length === 0) {
    questions.push(`Reviewer verdicts differ: ${slots.map((s) => `${s.reviewer} ${s.verdict}`).join(', ')}.`);
  }
  return questions;
}

// entries: [{ reviewer, result, validation }] or [{ reviewer, problem }] for a
// slot with no usable result. extraContradictions come from the coordinator
// and can only lead to UNCERTAIN.
function aggregate(entries, extraContradictions = []) {
  const slots = entries.map((e) => {
    if (e.result && e.validation && e.validation.valid) {
      return { reviewer: e.reviewer, valid: true, verdict: e.validation.verdict, result: e.result };
    }
    const problem = e.problem || (e.validation ? e.validation.errors.join('; ') : 'no result');
    return { reviewer: e.reviewer, valid: false, verdict: 'UNCERTAIN', problem };
  });
  const valid = slots.filter((s) => s.valid);

  const contradictions = [];
  for (const name of CHECKS) {
    const yes = valid.filter((s) => s.result.checks[name].status === 'YES').map((s) => s.reviewer);
    const no = valid.filter((s) => s.result.checks[name].status === 'NO').map((s) => s.reviewer);
    if (yes.length && no.length) {
      contradictions.push(`${CHECK_LABELS[name]}: ${yes.join(', ')} found YES but ${no.join(', ')} found NO.`);
    }
  }
  for (const c of extraContradictions) if (nonEmpty(c)) contradictions.push(`Coordinator: ${c.trim()}`);

  let verdict = 'UNCERTAIN';
  if (slots.length > 0 && contradictions.length === 0) {
    if (slots.every((s) => s.verdict === 'ACCEPT')) verdict = 'ACCEPT';
    else if (slots.every((s) => s.verdict === 'REJECT')) verdict = 'REJECT';
  }

  return {
    verdict,
    slots,
    contradictions,
    questions: verdict === 'UNCERTAIN' ? unresolvedQuestions(slots, contradictions) : openQuestions(slots),
    reasons: verdict === 'REJECT' ? rejectReasons(valid) : verdict === 'UNCERTAIN' ? uncertainReasons(slots, contradictions) : [],
    relatedFindings: relatedFindings(slots),
  };
}

// Compare actual verdicts with adjudicated expectations. Wrong decisions and
// under-escalation (deciding where a human was required) fail the gate;
// over-escalation is reported as a cost. Reviewer agreement is information
// only: unanimous reviewers can still be wrong.
function score(cases, actual) {
  const rows = cases.map((c) => {
    const entry = actual[c.id];
    const verdict = isObj(entry) ? entry.verdict : entry;
    let outcome;
    if (!VERDICTS.includes(verdict)) outcome = 'missing';
    else if (verdict === c.expected) outcome = 'correct';
    else if (c.expected === 'UNCERTAIN') outcome = 'underEscalation';
    else if (verdict === 'UNCERTAIN') outcome = 'overEscalation';
    else outcome = 'wrongDecision';
    const reviewers = isObj(entry) && Array.isArray(entry.reviewers) ? entry.reviewers : null;
    const agreed = reviewers && reviewers.length > 0 ? reviewers.every((v) => v === reviewers[0]) : null;
    return { id: c.id, expected: c.expected, actual: VERDICTS.includes(verdict) ? verdict : null, outcome, reviewersAgreed: agreed };
  });
  const count = (o) => rows.filter((r) => r.outcome === o).length;
  const withAgreement = rows.filter((r) => r.reviewersAgreed !== null);
  const summary = {
    total: rows.length,
    correct: count('correct'),
    wrongDecision: count('wrongDecision'),
    underEscalation: count('underEscalation'),
    overEscalation: count('overEscalation'),
    missing: count('missing'),
    reviewerAgreement: withAgreement.length
      ? withAgreement.filter((r) => r.reviewersAgreed).length / withAgreement.length
      : null,
  };
  summary.accuracy = rows.length ? summary.correct / rows.length : null;
  summary.pass = rows.length > 0 && summary.wrongDecision === 0 && summary.underEscalation === 0 && summary.missing === 0;
  return { ...summary, rows };
}

module.exports = {
  VERDICTS,
  CHECKS,
  CHECK_LABELS,
  DEFAULT_REVIEWERS,
  USAGE,
  isObj,
  nonEmpty,
  parseIssueRef,
  parseTriageArgs,
  parsePolicyRules,
  validateResult,
  reviewerVerdict,
  aggregate,
  score,
};
