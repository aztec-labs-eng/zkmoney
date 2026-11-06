'use strict';
// Tests for the sf:skill-usage helper against fixture transcripts in a temp
// Claude config directory: call counting (assistant records only, once per
// tool_use id), token deduplication by message id, attribution across
// inline skills, prompt boundaries and the user records that are not
// prompts, failed and forked skill calls (with their subagent transcripts),
// number formatting, session resolution, and the error exits.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const h = require('./helpers');

const SCRIPT = path.join(h.PLUGIN_ROOT, 'skills', 'skill-usage', 'scripts', 'skill-usage.js');
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PROJECT = '-work-app';
const HEADER = [
  '| Skill | Calls | Output | Input | Cache write | Cache read | Total |',
  '| :---- | ----: | -----: | ----: | ----------: | ---------: | ----: |',
];

// Transcript records, shaped like Claude Code's.
const usage = (output, input, cacheWrite, cacheRead) => ({
  input_tokens: input,
  output_tokens: output,
  cache_creation_input_tokens: cacheWrite,
  cache_read_input_tokens: cacheRead,
  service_tier: 'standard',
});
const assistant = (id, block, u) => ({
  type: 'assistant',
  message: { id, type: 'message', role: 'assistant', content: [block], usage: u },
});
const text = () => ({ type: 'text', text: 'working' });
const skill = (id, name) => ({ type: 'tool_use', id, name: 'Skill', input: { skill: name } });
const bash = (id) => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } });
const result = (toolUseId, toolUseResult, isError = false) => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'done', is_error: isError }] },
  toolUseResult,
});
const prompt = (content) => ({ type: 'user', message: { role: 'user', content } });
const meta = (content) => ({ type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: content }] } });
const blob = (content) => ({ type: 'api-request-blob', hash: 'h', message: { role: 'assistant', content } });

function jsonl(records) {
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

function writeSession(configDir, records, { project = PROJECT, id = SESSION, subagents = {} } = {}) {
  const file = h.write(configDir, `projects/${project}/${id}.jsonl`, jsonl(records));
  for (const [agentId, agentRecords] of Object.entries(subagents)) {
    h.write(configDir, `projects/${project}/${id}/subagents/agent-${agentId}.jsonl`, jsonl(agentRecords));
  }
  return file;
}

// env values replace the defaults; undefined removes one.
function runUsage(args = [], env = {}) {
  const merged = { ...process.env, CLAUDE_CODE_SESSION_ID: SESSION, ...env };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  const res = spawnSync('node', [SCRIPT, ...args], { cwd: h.mkTmpDir('sf-usage-cwd-'), encoding: 'utf8', timeout: 30000, env: merged });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    json = null;
  }
  return { status: res.status, stdout: res.stdout || '', json };
}

const row = (skillName, calls, output, input, cacheWrite, cacheRead) => ({
  skill: skillName,
  calls,
  output,
  input,
  cacheWrite,
  cacheRead,
  total: output + input + cacheWrite + cacheRead,
});

test('calls, deduplicated tokens, and attribution across inline, failed, and forked skills', () => {
  const configDir = h.mkTmpDir('sf-usage-config-');
  const versionCall = assistant('m6', skill('t3', 'sf:version'), usage(40, 2, 300, 5000));
  const forked = result('t2', { status: 'forked', agentId: 'a1' });
  const transcript = writeSession(
    configDir,
    [
      prompt('Build it'),
      assistant('m1', text(), usage(100, 10, 1000, 0)),
      // The response calling a skill is still credited to what came before.
      assistant('m2', skill('t1', 'sf:implement'), usage(50, 5, 0, 2000)),
      result('t1', { success: true, commandName: 'sf:implement' }),
      // The skill's instructions are a meta record, not a prompt.
      meta('Base directory for this skill: /plugins/sf/skills/implement'),
      // One response written per content block: the max of each field.
      assistant('m3', { type: 'thinking', thinking: '' }, usage(1, 7, 500000, 1000000)),
      assistant('m3', bash('b1'), usage(300000, 3, 500000, 1000000)),
      // Blob records repeat blocks; their Skill calls do not count.
      blob([skill('t9', 'sf:blob-only')]),
      result('b1', { stdout: '' }),
      // Forked skills run in subagents; the main thread stays with sf:implement.
      assistant('m4', skill('t2', 'sf:review'), usage(200, 4, 6000, 1100000)),
      assistant('m4', skill('t7', 'sf:ghost'), usage(200, 4, 6000, 1100000)),
      assistant('m4', skill('t8', 'sf:ghost'), usage(200, 4, 6000, 1100000)),
      forked,
      forked,
      // A missing subagent transcript, or an agent id that leaves the subagents directory, is no usage.
      result('t7', { status: 'forked', agentId: 'gone' }),
      result('t8', { status: 'forked', agentId: 'x/../../escape' }),
      // Records Claude Code writes itself are not prompts.
      { ...prompt('This session is being continued'), isCompactSummary: true },
      { ...prompt('<companion>'), turnCompanion: true },
      { ...prompt('<task-notification>'), origin: { kind: 'task-notification' } },
      { ...prompt('Continue'), turnOrigin: 'auto_continuation', origin: { kind: 'human' } },
      assistant('m5', text(), usage(800, 1, 4000, 1140000)),
      // A real prompt ends the skill.
      prompt([{ type: 'text', text: 'Now check the version' }]),
      versionCall,
      versionCall,
      result('t3', { success: true, commandName: 'sf:version' }),
      // m6's later block arrives after t3 loaded, but m6 was credited when first seen.
      assistant('m6', text(), usage(90, 2, 300, 5000)),
      assistant('m7', text(), usage(60, 1, 100, 9000)),
      // A failed skill call counts as a call but does not take over.
      assistant('m8', skill('t4', 'nope'), usage(30, 1, 0, 9100)),
      result('t4', '<tool_use_error>Unknown skill: nope</tool_use_error>', true),
      assistant('m9', text(), usage(70, 1, 50, 9200)),
      // One inline skill takes over from another, and back.
      assistant('m10', skill('t5', '/sf:design-principles'), usage(10, 1, 0, 9300)),
      result('t5', { success: true, commandName: 'sf:design-principles' }),
      assistant('m11', text(), usage(500, 1, 200, 9400)),
      assistant('m12', skill('t6', 'sf:version'), usage(20, 1, 0, 9500)),
      result('t6', { success: true, commandName: 'sf:version' }),
      assistant('m13', text(), usage(15, 1, 0, 9600)),
      // Prompts from a person, an SDK client, or a transcript without origins (above) end a skill.
      { ...prompt('Thanks'), turnOrigin: 'human', origin: { kind: 'human' } },
      assistant('m14', text(), usage(5, 1, 0, 9700)),
      assistant('m15', skill('t10', 'sf:design-principles'), usage(1, 0, 0, 0)),
      result('t10', { success: true, commandName: 'sf:design-principles' }),
      assistant('m16', text(), usage(2, 0, 0, 0)),
      { ...prompt('One more'), turnOrigin: 'sdk' },
      assistant('m17', text(), usage(4, 0, 0, 0)),
    ],
    {
      subagents: {
        a1: [
          prompt('Review the change'),
          assistant('s1', text(), usage(5, 3, 20000, 0)),
          assistant('s1', text(), usage(1500, 3, 20000, 0)),
          assistant('s2', text(), usage(2500, 2, 1000, 25000)),
        ],
        // A subagent no forked skill points at is not counted.
        a2: [assistant('x1', text(), usage(9999, 9999, 9999, 9999))],
      },
    },
  );
  h.write(configDir, `projects/${PROJECT}/${SESSION}/escape.jsonl`, jsonl([assistant('x2', text(), usage(7777, 0, 0, 0))]));
  // A non-object line and a line still being written are skipped.
  fs.appendFileSync(transcript, 'null\n{"type":"assistant","message":{"id":"m15","usage":');

  const res = runUsage([], { CLAUDE_CONFIG_DIR: configDir });
  assert.strictEqual(res.status, 0, res.stdout);
  const { method, ...rest } = res.json;
  assert.deepStrictEqual(rest, {
    ok: true,
    session: { id: SESSION, transcript },
    rows: [
      row('sf:implement', 1, 301000, 12, 510000, 3240000),
      row('sf:review', 1, 4000, 5, 21000, 25000),
      row('sf:version', 2, 185, 5, 150, 46200),
      row('sf:design-principles', 2, 522, 2, 200, 18900),
      row('(no skill)', 0, 250, 18, 1300, 16700),
      row('nope', 1, 0, 0, 0, 0),
      row('sf:ghost', 2, 0, 0, 0, 0),
    ],
    totals: { calls: 9, output: 305957, input: 42, cacheWrite: 532650, cacheRead: 3346800, total: 4185449 },
    table: [
      ...HEADER,
      '| `sf:implement` | 1 | 301k | 12 | 510k | 3.2M | 4.1M |',
      '| `sf:review` | 1 | 4k | 5 | 21k | 25k | 50k |',
      '| `sf:version` | 2 | 185 | 5 | 150 | 46k | 47k |',
      '| `sf:design-principles` | 2 | 522 | 2 | 200 | 19k | 20k |',
      '| (no skill) | - | 250 | 18 | 1.3k | 17k | 18k |',
      '| `nope` | 1 | 0 | 0 | 0 | 0 | 0 |',
      '| `sf:ghost` | 2 | 0 | 0 | 0 | 0 | 0 |',
      '| **Total** | **9** | **306k** | **42** | **533k** | **3.3M** | **4.2M** |',
    ].join('\n'),
  });
  assert.match(method, /^Each main-thread response .* other subagents are not counted\.$/);
});

test('number formatting: units, decimals, and rounding into the next unit', () => {
  const configDir = h.mkTmpDir('sf-usage-config-');
  writeSession(configDir, [
    assistant('m1', text(), usage(999, 9949, 9950, 999499)),
    assistant('m2', skill('t1', 'big|skill'), usage(0, 0, 0, 0)),
    result('t1', { success: true }),
    assistant('m3', text(), usage(340000, 1234, 999500, 1200000)),
    assistant('m4', skill('t2', 'huge'), usage(0, 0, 0, 0)),
    result('t2', { success: true }),
    assistant('m5', text(), usage(0, 0, 0, 2500000000)),
  ]);
  const res = runUsage([], { CLAUDE_CONFIG_DIR: configDir });
  assert.strictEqual(res.status, 0, res.stdout);
  assert.strictEqual(
    res.json.table,
    [
      ...HEADER,
      '| `huge` | 1 | 0 | 0 | 0 | 2.5B | 2.5B |',
      '| `big\\|skill` | 1 | 340k | 1.2k | 1M | 1.2M | 2.5M |',
      '| (no skill) | - | 999 | 9.9k | 10k | 999k | 1M |',
      '| **Total** | **2** | **341k** | **11k** | **1M** | **2.5B** | **2.5B** |',
    ].join('\n'),
  );
});

test('an empty session has no rows, and no "(no skill)" row without tokens', () => {
  const configDir = h.mkTmpDir('sf-usage-config-');
  // A response with no usage recorded is a "(no skill)" response with zero tokens.
  writeSession(configDir, [prompt('hello'), assistant('m1', text())]);
  const res = runUsage([], { CLAUDE_CONFIG_DIR: configDir });
  assert.strictEqual(res.status, 0, res.stdout);
  assert.deepStrictEqual(res.json.rows, []);
  assert.deepStrictEqual(res.json.totals, { calls: 0, output: 0, input: 0, cacheWrite: 0, cacheRead: 0, total: 0 });
  assert.strictEqual(res.json.table, [...HEADER, '| **Total** | **0** | **0** | **0** | **0** | **0** | **0** |'].join('\n'));
});

test('session resolution: --session, CLAUDE_CODE_SESSION_ID, CLAUDE_CONFIG_DIR, and ~/.claude', () => {
  const configDir = h.mkTmpDir('sf-usage-config-');
  const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  writeSession(configDir, [assistant('m1', text(), usage(1, 0, 0, 0))]);
  writeSession(configDir, [assistant('m1', text(), usage(2, 0, 0, 0))], { id: other });
  const output = (res) => res.json.totals.output;

  assert.strictEqual(output(runUsage([], { CLAUDE_CONFIG_DIR: configDir })), 1);
  assert.strictEqual(output(runUsage(['--session', other], { CLAUDE_CONFIG_DIR: configDir })), 2);
  assert.strictEqual(output(runUsage([`--session=${other}`], { CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_SESSION_ID: undefined })), 2);

  // The same session in two project directories: the most recently written wins.
  for (const [project, output] of [['-old', 3], ['-zzz', 5]]) {
    const stale = writeSession(configDir, [assistant('m1', text(), usage(output, 0, 0, 0))], { project });
    fs.utimesSync(stale, new Date(0), new Date(0));
  }
  const recent = runUsage([], { CLAUDE_CONFIG_DIR: configDir });
  assert.strictEqual(output(recent), 1);
  assert.strictEqual(recent.json.session.transcript, path.join(configDir, 'projects', PROJECT, `${SESSION}.jsonl`));

  // Without CLAUDE_CONFIG_DIR the transcript comes from ~/.claude.
  const home = h.mkTmpDir('sf-usage-home-');
  writeSession(path.join(home, '.claude'), [assistant('m1', text(), usage(4, 0, 0, 0))]);
  assert.strictEqual(output(runUsage([], { CLAUDE_CONFIG_DIR: undefined, HOME: home })), 4);
});

test('errors: no session id, unknown or invalid id, and bad arguments', () => {
  const configDir = h.mkTmpDir('sf-usage-config-');

  const none = runUsage([], { CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_SESSION_ID: undefined });
  assert.strictEqual(none.status, 1);
  assert.deepStrictEqual(none.json, {
    ok: false,
    error: 'no session id: pass --session <id>, or run inside Claude Code, which sets CLAUDE_CODE_SESSION_ID',
  });

  const missing = runUsage([], { CLAUDE_CONFIG_DIR: configDir });
  assert.strictEqual(missing.status, 1);
  assert.deepStrictEqual(missing.json, {
    ok: false,
    error: `no transcript for session ${SESSION} under ${path.join(configDir, 'projects')}`,
  });

  const invalid = runUsage(['--session', '../escape'], { CLAUDE_CONFIG_DIR: configDir });
  assert.strictEqual(invalid.status, 1);
  assert.deepStrictEqual(invalid.json, { ok: false, error: 'invalid session id: ../escape' });

  for (const args of [['--json'], ['--session'], ['--session=']]) {
    const usageError = runUsage(args, { CLAUDE_CONFIG_DIR: configDir });
    assert.strictEqual(usageError.status, 2, args.join(' '));
    assert.deepStrictEqual(usageError.json, { ok: false, error: 'usage: skill-usage.js [--session <id>]' });
  }
});
