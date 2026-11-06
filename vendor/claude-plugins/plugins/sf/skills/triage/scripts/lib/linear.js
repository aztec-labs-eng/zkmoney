'use strict';
// Pure Linear helpers for sf:triage: build the template variables for the
// verdict comment, render a template, and plan an idempotent update from the
// issue's current state. No network and no file access; triage.js does I/O.

const { CHECKS, CHECK_LABELS, nonEmpty } = require('./decide');

const NEEDS_HUMAN_LABEL = 'needs-human';
// Labels a REJECT applies, by why the report was rejected: the basis of a
// check 1 or check 2 NO, or a check 3 policy NO. Rename them here to match
// the team's labels.
const REJECT_LABELS = {
  'not-found': 'not-found',
  disproved: 'disproven',
  'already-fixed': 'already-fixed',
  'code-unreachable': 'code-unreachable',
  'out-of-scope': 'out-of-scope',
  other: 'rejected-other',
  notWorthFixing: 'not-worth-fixing',
};
const MANAGED_LABELS = [NEEDS_HUMAN_LABEL, ...new Set(Object.values(REJECT_LABELS))];
const TEMPLATE_FILES = { ACCEPT: 'accept.md', REJECT: 'reject.md', UNCERTAIN: 'uncertain.md' };
// A REJECT where every reviewer rejected on check 1 ran no reproduction, so
// its comment shows what the reviewers verified instead.
const STATIC_REJECT_TEMPLATE = 'reject-static.md';
const MAX_OBSERVED = 10;
const MAX_INFERRED = 5;
// Evidence strength by its ref: executed (a command line, or a file under
// evidence/), then a code or document citation, then no ref at all.
const EXECUTED = 0;
const CITED = 1;
const UNREFERENCED = 2;
// Commit SHAs: 7 to 40 hex characters with at least one letter and one digit.
const SHA_RE = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g;

// The footer is plain text rather than an HTML comment so it survives
// Linear's Markdown normalization. It identifies the run for idempotency.
// Only the last line counts, so a marker quoted in the body is not a footer.
const FOOTER_RE = /(?:^|\n)sf:triage run (\d{8}T\d{6}Z-[0-9a-f]{4}), verdict (ACCEPT|REJECT|UNCERTAIN)$/;

function footer(runId, verdict) {
  return `sf:triage run ${runId}, verdict ${verdict}`;
}

function parseFooter(body) {
  const m = FOOTER_RE.exec(String(body || '').trimEnd());
  return m ? { runId: m[1], verdict: m[2] } : null;
}

function bullets(items, empty) {
  return items.length ? items.map((i) => `- ${i}`).join('\n') : empty;
}

function cell(check) {
  if (check.status === 'SKIPPED') return 'skipped';
  const extra = [];
  if (check.status === 'NO' && check.basis) extra.push(check.basis);
  if (Array.isArray(check.rules) && check.rules.length) extra.push(check.rules.join(', '));
  return extra.length ? `${check.status} (${extra.join('; ')})` : check.status;
}

function matrix(slots) {
  const head = `| Reviewer | ${CHECKS.map((n) => CHECK_LABELS[n]).join(' | ')} | Verdict |`;
  const rule = `| :-- | ${CHECKS.map(() => ':--').join(' | ')} | :-- |`;
  const rows = slots.map((s) => {
    if (!s.valid) return `| ${s.reviewer} | no valid result | | | ${s.verdict} |`;
    return `| ${s.reviewer} | ${CHECKS.map((n) => cell(s.result.checks[n])).join(' | ')} | ${s.verdict} |`;
  });
  return [head, rule, ...rows].join('\n');
}

function setupNote(slot) {
  const env = slot.result.environment;
  return env.setup === 'ok' || env.setup === 'not_started' ? '' : ` (setup ${env.setup}: ${env.detail.trim()})`;
}

// primary reproduced the failure; fallback is the first reviewer that at
// least attempted a reproduction, so every verdict shows a command.
function reproductionBlock(slots, primary, fallback, reproductionBody) {
  const valid = slots.filter((s) => s.valid);
  const status = valid.map((s) => `${s.reviewer} ${s.result.checks.reproducible.status}${setupNote(s)}`);
  const invalid = slots.filter((s) => !s.valid).map((s) => `${s.reviewer} no valid result`);
  const statusLine = `Reviewers: ${[...status, ...invalid].join('; ')}.`;
  if (!fallback) return `No reviewer ran a reproduction. ${statusLine}`;
  const r = fallback.result.checks.reproducible.reproduction;
  const source = primary ? `Shown from ${primary.reviewer}.` : `Attempted by ${fallback.reviewer}; the reported failure was not reproduced.`;
  const parts = ['```', r.command.trim(), '```', `${source} ${statusLine}`];
  if (primary && nonEmpty(reproductionBody)) parts.push('', '```', reproductionBody.replace(/\s+$/, ''), '```');
  return parts.join('\n');
}

function strength(ref) {
  if (!ref) return UNREFERENCED;
  return ref.startsWith('evidence/') || /\s/.test(ref) ? EXECUTED : CITED;
}

// Observed or inferred items from every valid reviewer, identical items
// merged, ranked by strength and then taken from the reviewers in turn, so
// one reviewer's long list cannot crowd out another's executed check.
function rankedEvidence(slots, kind) {
  const byKey = new Map();
  for (const s of slots) {
    if (!s.valid) continue;
    for (const name of CHECKS) {
      const c = s.result.checks[name];
      if (c.status === 'SKIPPED') continue;
      for (const e of c.evidence) {
        if (e.kind !== kind) continue;
        const ref = nonEmpty(e.ref) ? e.ref.trim() : '';
        const key = `${name}\u0000${e.detail.trim()}\u0000${ref}`;
        if (!byKey.has(key)) byKey.set(key, { name, detail: e.detail.trim(), ref, tier: strength(ref), reviewers: [] });
        byKey.get(key).reviewers.push(s.reviewer);
      }
    }
  }
  const items = [...byKey.values()];
  const order = slots.map((s) => s.reviewer);
  const ranked = [];
  for (const tier of [EXECUTED, CITED, UNREFERENCED]) {
    const queues = order.map((r) => items.filter((i) => i.tier === tier && i.reviewers[0] === r));
    for (let k = 0; queues.some((q) => k < q.length); k++) {
      for (const q of queues) if (k < q.length) ranked.push(q[k]);
    }
  }
  return ranked;
}

function listEvidence(items, max, kind) {
  const lines = items.slice(0, max).map(
    (i) => `${i.reviewers.join(', ')}, ${CHECK_LABELS[i.name]}: ${i.detail}${i.ref ? ` (\`${i.ref}\`)` : ''}`,
  );
  const left = items.length - max;
  if (left > 0) lines.push(`${left} lower-ranked ${kind} item${left === 1 ? '' : 's'} not shown.`);
  return bullets(lines, '- None');
}

// skipExecuted: the executed items are already shown under Verification.
function evidenceBlock(slots, { skipExecuted = false } = {}) {
  const observed = rankedEvidence(slots, 'observed').filter((i) => !(skipExecuted && i.tier === EXECUTED));
  const inferred = rankedEvidence(slots, 'inferred');
  return `Observed:\n${listEvidence(observed, MAX_OBSERVED, 'observed')}\n\nInferred, not executed:\n${listEvidence(inferred, MAX_INFERRED, 'inferred')}`;
}

// True when every reviewer rejected on check 1 (not found, fixed, code
// unreachable, out of scope, or another stated reason), so no reproduction
// ran.
function isStaticReject(decision) {
  return decision.verdict === 'REJECT' && decision.slots.length > 0
    && decision.slots.every((s) => s.valid && s.result.checks.present.status === 'NO');
}

function templateFile(decision) {
  return isStaticReject(decision) ? STATIC_REJECT_TEMPLATE : TEMPLATE_FILES[decision.verdict];
}

// What the reviewers executed to confirm the rejection, and the commits the
// reviewers who found it fixed cited, in their own words.
function verificationBlock(slots) {
  const executed = rankedEvidence(slots, 'observed').filter((i) => i.tier === EXECUTED);
  const lines = executed.slice(0, MAX_OBSERVED).map((i) => {
    const who = i.reviewers.join(', ');
    return i.ref.startsWith('evidence/') ? `${who} (\`${i.ref}\`): ${i.detail}` : `${who} ran \`${i.ref}\`: ${i.detail}`;
  });
  const left = executed.length - MAX_OBSERVED;
  if (left > 0) lines.push(`${left} more executed item${left === 1 ? '' : 's'} not shown.`);
  const parts = [lines.length
    ? bullets(lines, '')
    : 'No reviewer ran a command or test; the rejection rests on what is cited under Evidence.'];
  const commits = new Map();
  for (const s of slots) {
    const c = s.valid ? s.result.checks.present : null;
    if (!c || c.status !== 'NO' || c.basis !== 'already-fixed') continue;
    const text = [c.summary, ...c.evidence.flatMap((e) => [e.detail, e.ref || ''])].join('\n');
    for (const sha of text.match(SHA_RE) || []) {
      if (!commits.has(sha)) commits.set(sha, []);
      if (!commits.get(sha).includes(s.reviewer)) commits.get(sha).push(s.reviewer);
    }
  }
  if (commits.size) {
    parts.push(`Fix commits cited: ${[...commits].map(([sha, who]) => `\`${sha}\` (${who.join(', ')})`).join(', ')}.`);
  }
  return parts.join('\n\n');
}

// Defects reviewers found outside the reported code, each with its strongest
// observed reference.
function relatedFindingsBlock(findings) {
  const lines = (findings || []).map((f) => {
    const refs = f.evidence
      .filter((e) => e.kind === 'observed' && nonEmpty(e.ref))
      .map((e) => e.ref.trim())
      .sort((a, b) => strength(a) - strength(b));
    return `${f.reviewers.join(', ')}: ${f.summary}${refs.length ? ` (\`${refs[0]}\`)` : ''}`;
  });
  return bullets(lines, 'None.');
}

function limitationsBlock(verdict, slots, sources, stack) {
  const items = [];
  if (stack && stack.status !== 'ok') items.push(`Shared local stack ${stack.status || 'not recorded'}: ${stack.detail || 'no detail recorded'}`);
  for (const src of Array.isArray(sources) ? sources : []) {
    if (src && src.status === 'unavailable') items.push(`Unavailable source: ${src.ref} (${src.reason || 'no reason recorded'})`);
  }
  // The same gap reported by several reviewers is listed once.
  const grouped = new Map();
  const add = (text, reviewer) => {
    if (!grouped.has(text)) grouped.set(text, []);
    grouped.get(text).push(reviewer);
  };
  for (const s of slots) {
    if (!s.valid) {
      add(`produced no valid result: ${s.problem}`, s.reviewer);
      continue;
    }
    const env = s.result.environment;
    if (env.setup === 'failed' || env.setup === 'unavailable') add(`runtime setup ${env.setup}: ${env.detail.trim()}`, s.reviewer);
    for (const name of CHECKS) {
      const c = s.result.checks[name];
      // For an UNCERTAIN verdict, the gaps of UNCERTAIN checks are the open questions.
      if (c.status === 'SKIPPED' || (verdict === 'UNCERTAIN' && c.status === 'UNCERTAIN')) continue;
      for (const e of c.evidence) {
        if (e.kind === 'missing') add(`not established for ${CHECK_LABELS[name]}: ${e.detail.trim()}`, s.reviewer);
      }
    }
  }
  for (const [text, reviewers] of grouped) items.push(`${reviewers.join(', ')} ${text}`);
  return bullets(items, 'None.');
}

// Labels the verdict calls for: needs-human for UNCERTAIN, and for REJECT
// one label per distinct reason among the reviewers.
function verdictLabels(decision) {
  if (decision.verdict === 'UNCERTAIN') return [NEEDS_HUMAN_LABEL];
  if (decision.verdict !== 'REJECT') return [];
  const labels = new Set();
  for (const s of decision.slots) {
    if (!s.valid) continue;
    for (const name of CHECKS) {
      const c = s.result.checks[name];
      if (c.status === 'NO') labels.add(REJECT_LABELS[name === 'worthFixing' ? 'notWorthFixing' : c.basis]);
    }
  }
  return [...labels];
}

// input: { context, profile, stack, decision (from decide.aggregate), sources,
// reproductionBody, runDir }
function commentVars(input) {
  const { context, decision } = input;
  const slots = decision.slots;
  const primary = slots.find((s) => s.valid && s.result.checks.reproducible.status === 'YES') || null;
  const fallback = primary || slots.find((s) => s.valid && nonEmpty((s.result.checks.reproducible.reproduction || {}).command)) || null;
  const repro = fallback ? fallback.result.checks.reproducible.reproduction : null;
  const notEstablished = 'Not established: no reviewer reproduced the reported failure.';
  const staticReject = isStaticReject(decision);
  return {
    verdict: decision.verdict,
    issue: context.issue,
    runId: context.runId,
    commit: context.commit.slice(0, 12),
    branch: context.branch || 'detached HEAD',
    reviewers: String(slots.length),
    runbook: context.runbook ? context.runbook.path : 'none',
    profile: input.profile && nonEmpty(input.profile.name) ? input.profile.name : 'not recorded',
    matrix: matrix(slots),
    expected: repro && nonEmpty(repro.expected) ? repro.expected.trim() : notEstablished,
    observed: repro && nonEmpty(repro.observed) ? repro.observed.trim() : notEstablished,
    reproduction: reproductionBlock(slots, primary, fallback, input.reproductionBody),
    acceptanceCriteria: bullets(primary && Array.isArray(primary.result.acceptanceCriteria) ? primary.result.acceptanceCriteria : [], 'Not established.'),
    verification: verificationBlock(slots),
    evidence: evidenceBlock(slots, { skipExecuted: staticReject }),
    limitations: limitationsBlock(decision.verdict, slots, input.sources, input.stack),
    relatedFindings: relatedFindingsBlock(decision.relatedFindings),
    reason: bullets(decision.reasons, 'Not applicable.'),
    question: bullets(decision.questions, 'None.'),
    runDir: input.runDir,
  };
}

// Templates may start with an HTML comment documenting their placeholders;
// it is stripped. Every {{name}} must have a value.
function renderTemplate(template, vars) {
  const body = String(template).replace(/^\s*<!--[\s\S]*?-->\s*/, '');
  const missing = new Set();
  const out = body.replace(/\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g, (m, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name) || vars[name] === null || vars[name] === undefined) {
      missing.add(name);
      return m;
    }
    return String(vars[name]);
  });
  if (missing.size) throw new Error(`template placeholder without a value: ${[...missing].join(', ')}`);
  return out.trim();
}

function commentBody(rendered, runId, verdict) {
  return `${rendered}\n\n${footer(runId, verdict)}\n`;
}

function normalize(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .trim();
}

function findLabel(names, wanted) {
  return (Array.isArray(names) ? names : []).find((n) => String(n).toLowerCase() === wanted.toLowerCase()) || null;
}

function pickState(states, type, preferredNames, excludedNames = []) {
  const candidates = (Array.isArray(states) ? states : [])
    .filter((s) => s && s.type === type && !excludedNames.includes(String(s.name).toLowerCase()))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  return candidates.find((s) => preferredNames.includes(String(s.name).toLowerCase())) || candidates[0] || null;
}

// labels: the names verdictLabels returned for this run.
// state: { issue: { status: { name, type }, labels: [names] },
//          comments: [{ id, body }], teamStates: [{ id, name, type, position }],
//          teamLabels: [names] }
function planLinearUpdate({ runId, verdict, labels: wanted = [], body, state }) {
  const issue = state.issue || {};
  const marked = (Array.isArray(state.comments) ? state.comments : [])
    .map((c) => ({ ...c, mark: parseFooter(c.body) }))
    .filter((c) => c.mark);
  const notes = [];

  const own = marked.find((c) => c.mark.runId === runId);
  let comment;
  if (!own) comment = { action: 'create', body };
  else if (normalize(own.body) === normalize(body)) comment = { action: 'none', id: own.id };
  else comment = { action: 'update', id: own.id, body };

  const labels = { create: [], add: [], remove: [] };
  for (const name of wanted) {
    if (findLabel(issue.labels, name)) continue;
    const teamLabel = findLabel(state.teamLabels, name);
    if (!teamLabel) labels.create.push(name);
    labels.add.push(teamLabel || name);
  }
  // A triage label this verdict does not call for is removed only when the
  // latest earlier sf:triage comment shows triage applied it.
  const previous = marked
    .filter((c) => c.mark.runId !== runId)
    .sort((a, b) => a.mark.runId.localeCompare(b.mark.runId))
    .pop();
  for (const name of MANAGED_LABELS) {
    const current = findLabel(issue.labels, name);
    if (!current || findLabel(wanted, name)) continue;
    const owner = name === NEEDS_HUMAN_LABEL ? 'UNCERTAIN' : 'REJECT';
    if (previous && previous.mark.verdict === owner) labels.remove.push(current);
    else notes.push(`${current} kept: no earlier sf:triage ${owner} comment shows triage applied it`);
  }

  let stateChange = { action: 'none' };
  const status = issue.status || {};
  if (verdict === 'UNCERTAIN') {
    notes.push('UNCERTAIN keeps the current status');
  } else if (status.type !== 'triage') {
    notes.push(`status left as ${status.name || 'unknown'}: only issues in a Triage state are moved`);
  } else {
    const target = verdict === 'ACCEPT'
      ? pickState(state.teamStates, 'unstarted', ['todo', 'to do'])
      : pickState(state.teamStates, 'canceled', ['canceled', 'cancelled'], ['duplicate']);
    if (target) stateChange = { action: 'set', name: target.name, id: target.id || null };
    else notes.push(`no ${verdict === 'ACCEPT' ? 'unstarted (Todo)' : 'canceled'} state found for the team; status left unchanged`);
  }

  const noop = comment.action === 'none' && !labels.create.length && !labels.add.length
    && !labels.remove.length && stateChange.action === 'none';
  return { comment, labels, state: stateChange, noop, notes };
}

module.exports = {
  NEEDS_HUMAN_LABEL,
  REJECT_LABELS,
  TEMPLATE_FILES,
  templateFile,
  footer,
  parseFooter,
  verdictLabels,
  commentVars,
  renderTemplate,
  commentBody,
  planLinearUpdate,
};
