#!/usr/bin/env node
'use strict';
// sf:skill-usage helper: reports which skills a Claude Code session called,
// how many times, and the tokens attributed to each, from the session's
// transcript at <config>/projects/*/<id>.jsonl (config is CLAUDE_CONFIG_DIR,
// else ~/.claude). Prints JSON and writes nothing.
//
// Calls are the Skill tool_use blocks of assistant records, once per
// tool_use id (api-request-blob records repeat them, so they are skipped).
// Tokens come from assistant records' message.usage. A response is written
// once per content block, so records are merged by message id, keeping the
// largest value of each field. Each main-thread response is credited to the
// skill that most recently loaded inline, until another loads or a person
// sends a prompt: a user record that is not a tool_result or isMeta, and
// that Claude Code did not write itself (see isPrompt). A forked skill
// (toolUseResult.status "forked") leaves that unchanged and is credited
// with its own subagent transcript, <id>/subagents/agent-<agentId>.jsonl.
// Everything else is "(no skill)".
//
// Usage: node skill-usage.js [--session <id>]
// The id defaults to CLAUDE_CODE_SESSION_ID.
//
// Exit codes: 0 ok, 1 error (no session or transcript), 2 usage error.

const fs = require('fs');
const os = require('os');
const path = require('path');

const USAGE = 'usage: skill-usage.js [--session <id>]';
const NO_SKILL = '(no skill)';
const METHOD =
  'Each main-thread response (deduplicated by message id) is credited to the skill that most recently loaded inline, ' +
  'until another loads or the user sends a prompt, and otherwise to (no skill), which includes skills run as slash commands; ' +
  'a forked skill is credited with its subagent transcript; other subagents are not counted.';
const FIELDS = {
  output: 'output_tokens',
  input: 'input_tokens',
  cacheWrite: 'cache_creation_input_tokens',
  cacheRead: 'cache_read_input_tokens',
};
const ID = /^[\w-]+$/;

function out(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function parseArgs(argv) {
  let session;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--session' && i + 1 < argv.length) session = argv[++i];
    else if (arg.startsWith('--session=')) session = arg.slice('--session='.length);
    else return null;
    if (!session) return null;
  }
  return { session };
}

// One parsed object per line. A line that does not parse (the last one may
// still be being written) is skipped.
function readRecords(file) {
  const records = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record && typeof record === 'object') records.push(record);
    } catch {
      // partial or corrupt line
    }
  }
  return records;
}

// The session's transcript in any project directory, the most recently
// written if there are several.
function findTranscript(projectsDir, id) {
  let dirs;
  try {
    dirs = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  let best = null;
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const file = path.join(projectsDir, dir.name, `${id}.jsonl`);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (stat.isFile() && (!best || stat.mtimeMs > best.mtimeMs)) best = { file, mtimeMs: stat.mtimeMs };
  }
  return best && best.file;
}

function blocks(message) {
  return Array.isArray(message.content) ? message.content : [];
}

function zero() {
  return { output: 0, input: 0, cacheWrite: 0, cacheRead: 0 };
}

// Records the usage of one assistant record under its message id, creating
// the response, credited to skill, on its first record.
function addResponse(responses, record, skill) {
  const id = record.message.id || record.uuid;
  let response = responses.get(id);
  if (!response) {
    response = { skill, ...zero() };
    responses.set(id, response);
  }
  const usage = record.message.usage || {};
  for (const [key, field] of Object.entries(FIELDS)) {
    response[key] = Math.max(response[key], Number(usage[field]) || 0);
  }
}

function addUsage(target, usage) {
  for (const key of Object.keys(FIELDS)) target[key] += usage[key];
}

function sumUsage(responses) {
  const sum = zero();
  for (const r of responses) addUsage(sum, r);
  return sum;
}

// Total usage of a forked skill's subagent transcript, deduplicated by
// message id; zero when the agent id is unsafe or the file is unreadable.
function subagentUsage(subagentsDir, agentId) {
  if (!ID.test(agentId)) return zero();
  const responses = new Map();
  let records;
  try {
    records = readRecords(path.join(subagentsDir, `agent-${agentId}.jsonl`));
  } catch {
    return zero();
  }
  for (const r of records) if (r.type === 'assistant' && r.message) addResponse(responses, r, null);
  return sumUsage(responses.values());
}

function skillName(input) {
  const name = input && typeof input.skill === 'string' ? input.skill.trim().replace(/^\//, '') : '';
  return name || '(unnamed)';
}

// A user record a person sent, by Claude Code's own test. It also writes
// user records without isMeta for compaction summaries, companions of a
// turn, background task notices, schedules, and auto-continuations.
function isPrompt(record) {
  if (record.isMeta || record.isCompactSummary || record.turnCompanion) return false;
  if (record.origin && record.origin.kind !== 'human') return false;
  return record.turnOrigin === undefined || record.turnOrigin === 'human' || record.turnOrigin === 'sdk';
}

function attribute(records, subagentsDir) {
  const responses = new Map(); // message id -> { skill, ...usage }
  const calls = new Map(); // Skill tool_use id -> skill name
  const resolved = new Set(); // Skill tool_use ids whose result was seen
  const forked = []; // { skill, usage }
  let current = NO_SKILL;

  for (const record of records) {
    if (!record.message) continue;
    if (record.type === 'assistant') {
      addResponse(responses, record, current);
      for (const b of blocks(record.message)) {
        if (b.type === 'tool_use' && b.name === 'Skill' && b.id && !calls.has(b.id)) calls.set(b.id, skillName(b.input));
      }
    } else if (record.type === 'user') {
      const results = blocks(record.message).filter((b) => b.type === 'tool_result');
      if (!results.length) {
        if (isPrompt(record)) current = NO_SKILL;
        continue;
      }
      for (const result of results) {
        const skill = calls.get(result.tool_use_id);
        if (skill === undefined || resolved.has(result.tool_use_id)) continue;
        resolved.add(result.tool_use_id);
        const res = record.toolUseResult;
        if (res && res.status === 'forked') {
          forked.push({ skill, usage: subagentUsage(subagentsDir, String(res.agentId || '')) });
        } else if (!result.is_error) {
          current = skill;
        }
      }
    }
  }

  const rows = new Map();
  const row = (skill) => {
    if (!rows.has(skill)) rows.set(skill, { skill, calls: 0, ...zero() });
    return rows.get(skill);
  };
  for (const skill of calls.values()) row(skill).calls++;
  for (const response of responses.values()) addUsage(row(response.skill), response);
  for (const f of forked) addUsage(row(f.skill), f.usage);

  const list = [...rows.values()]
    .map((r) => ({ ...r, total: r.output + r.input + r.cacheWrite + r.cacheRead }))
    .filter((r) => r.skill !== NO_SKILL || r.total > 0)
    .sort((a, b) => b.total - a.total || a.skill.localeCompare(b.skill));
  const totals = { calls: 0, ...zero(), total: 0 };
  for (const r of list) for (const key of Object.keys(totals)) totals[key] += r[key];
  return { rows: list, totals };
}

// 999, 1.2k, 12k, 340k, 1M, 1.2M, 15M: one decimal below 10 of a unit
// (".0" dropped), whole units from 10, and the next unit once rounding
// reaches 1000.
const UNITS = [['k', 1e3], ['M', 1e6], ['B', 1e9]];
function formatTokens(n) {
  if (n < 1000) return String(n);
  const [unit, size] = UNITS.find(([, s], i) => Math.round(n / s) < 1000 || i === UNITS.length - 1);
  const v = n / size;
  return (v < 9.95 ? v.toFixed(1).replace(/\.0$/, '') : String(Math.round(v))) + unit;
}

function cell(skill) {
  if (skill === NO_SKILL) return skill;
  return '`' + skill.replace(/[`\r\n]/g, '').replace(/\|/g, '\\|') + '`';
}

function table(rows, totals) {
  const line = (cells) => `| ${cells.join(' | ')} |`;
  const numbers = (r) => [r.output, r.input, r.cacheWrite, r.cacheRead, r.total].map(formatTokens);
  return [
    line(['Skill', 'Calls', 'Output', 'Input', 'Cache write', 'Cache read', 'Total']),
    line([':----', '----:', '-----:', '----:', '----------:', '---------:', '----:']),
    ...rows.map((r) => line([cell(r.skill), r.skill === NO_SKILL ? '-' : String(r.calls), ...numbers(r)])),
    line(['**Total**', `**${totals.calls}**`, ...numbers(totals).map((n) => `**${n}**`)]),
  ].join('\n');
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    out({ ok: false, error: USAGE });
    return 2;
  }
  const id = args.session || process.env.CLAUDE_CODE_SESSION_ID;
  if (!id) {
    out({ ok: false, error: 'no session id: pass --session <id>, or run inside Claude Code, which sets CLAUDE_CODE_SESSION_ID' });
    return 1;
  }
  if (!ID.test(id)) {
    out({ ok: false, error: `invalid session id: ${id}` });
    return 1;
  }
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const projectsDir = path.join(configDir, 'projects');
  const transcript = findTranscript(projectsDir, id);
  if (!transcript) {
    out({ ok: false, error: `no transcript for session ${id} under ${projectsDir}` });
    return 1;
  }
  let records;
  try {
    records = readRecords(transcript);
  } catch (err) {
    out({ ok: false, error: `cannot read ${transcript}: ${err.message}` });
    return 1;
  }
  const { rows, totals } = attribute(records, path.join(path.dirname(transcript), id, 'subagents'));
  out({ ok: true, session: { id, transcript }, rows, totals, table: table(rows, totals), method: METHOD });
  return 0;
}

process.exitCode = main(process.argv.slice(2));
