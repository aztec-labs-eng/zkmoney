'use strict';
// Tests for the pr-visuals scripts: the diff signals and their recommendation, the recorder against
// a fake Playwright page, the clip harness and run-clip, the compose spec and timeline, and publish
// against a local bare remote. An end-to-end recording and composition runs only when
// SF_TEST_PLAYWRIGHT_FROM names a directory with Playwright and ffmpeg is available.
const test = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');
const { pathToFileURL } = require('url');

const h = require('./helpers');

const SCRIPTS = path.join(h.PLUGIN_ROOT, 'skills', 'pr-visuals', 'scripts');
const script = (name) => path.join(SCRIPTS, name);
const load = (name) => import(pathToFileURL(script(name)).href);

function runNode(args, { cwd, input, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', args, { cwd: cwd || os.tmpdir(), env: env || process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

function diffOf(file, added, removed = []) {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    '',
  ].join('\n');
}

// --- signals ---------------------------------------------------------------------------------

test('signals: a change with no UI file recommends no visual', async () => {
  const { analyze } = await load('signals.mjs');
  const res = analyze(diffOf('server/api.ts', ['export const x = setTimeout(f, 10)']));
  assert.strictEqual(res.recommend, 'none');
  assert.deepStrictEqual(res.uiFiles, []);
});

test('signals: motion in a stylesheet recommends a recording', async () => {
  const { analyze } = await load('signals.mjs');
  const res = analyze(diffOf('src/ui/shell.css', ['@keyframes shimmer { from { opacity: 0 } }', '.x { animation: shimmer 1s; }']));
  assert.strictEqual(res.recommend, 'recording');
  assert.ok(res.signals.motion.strong >= 2);
  assert.match(res.why, /motion/);
});

test('signals: a removed animation still counts', async () => {
  const { analyze } = await load('signals.mjs');
  const res = analyze(diffOf('src/Card.tsx', [], ['<div className="transition duration-200">']));
  assert.strictEqual(res.recommend, 'recording');
  assert.strictEqual(res.signals.motion.hits[0].sign, '-');
});

test('signals: a static style or copy change recommends screenshots', async () => {
  const { analyze } = await load('signals.mjs');
  const res = analyze(diffOf('src/components/Button.tsx', ['<button className="btn" style={{ color: "red" }}>Pay</button>']));
  assert.strictEqual(res.recommend, 'screenshots');
  const copy = analyze(diffOf('src/ui/balance.copy.ts', ['export const copy = { title: "Funds" } as const']));
  assert.strictEqual(copy.recommend, 'screenshots');
  assert.deepStrictEqual(copy.uiFiles, ['src/ui/balance.copy.ts']);
});

test('signals: weak signals need two kinds to recommend a recording', async () => {
  const { analyze } = await load('signals.mjs');
  const one = analyze(diffOf('src/Form.tsx', ['<button disabled={!ready}>Pay</button>']));
  assert.strictEqual(one.recommend, 'screenshots');
  assert.match(one.why, /weak interaction/);
  const two = analyze(diffOf('src/Form.tsx', ['<button disabled={isLoading}>Pay</button>']));
  assert.strictEqual(two.recommend, 'recording');
  assert.match(two.why, /2 kinds/);
});

test('signals: tests, stories, and non-UI scripts are not UI files', async () => {
  const { analyze, isUiFile } = await load('signals.mjs');
  for (const p of ['src/components/Card.test.tsx', 'src/components/Card.spec.tsx', 'src/Card.stories.tsx', 'e2e/Page.tsx', 'test/ui/x.tsx', 'src/lib/math.ts', 'src/components/types.d.ts']) {
    assert.strictEqual(isUiFile(p), false, p);
  }
  for (const p of ['src/Card.tsx', 'app/page.ts', 'src/features/send/Send.ts', 'styles/main.scss', 'src/lib/balance.copy.ts']) {
    assert.strictEqual(isUiFile(p), true, p);
  }
  // Motion in the test file must not count toward the UI change beside it.
  const res = analyze(diffOf('src/Card.tsx', ['<div className="card" />']) + diffOf('src/Card.test.tsx', ['@keyframes spin {}']));
  assert.deepStrictEqual(res.uiFiles, ['src/Card.tsx']);
  assert.strictEqual(res.recommend, 'screenshots');
});

test('signals: a pattern counts once per file', async () => {
  const { analyze } = await load('signals.mjs');
  const res = analyze(diffOf('src/a.css', ['.a { animation: x 1s; }', '.b { animation: y 1s; }', '.c { animation: z 1s; }']));
  assert.strictEqual(res.signals.motion.strong, 1);
  assert.strictEqual(res.signals.motion.hits.length, 1);
});

test('signals: hunk counts, not leading dashes, end a hunk', async () => {
  const { parseDiff } = await load('signals.mjs');
  const diff = [
    'diff --git a/q.sql b/q.sql',
    '--- a/q.sql',
    '+++ b/q.sql',
    '@@ -3,2 +3,1 @@',
    '--- a removed SQL comment',
    '-select 1;',
    '+select 2;',
    '',
  ].join('\n');
  assert.deepStrictEqual(parseDiff(diff).map((l) => [l.path, l.line, l.sign, l.text]), [
    ['q.sql', 3, '-', '-- a removed SQL comment'],
    ['q.sql', 4, '-', 'select 1;'],
    ['q.sql', 3, '+', 'select 2;'],
  ]);
});

test('signals: C-quoted paths in diff headers are decoded', async () => {
  const { analyze } = await load('signals.mjs');
  const quoted = '"b/src/components/M\\303\\251daille.tsx"';
  const diff = [`diff --git ${quoted.replace('"b/', '"a/')} ${quoted}`, '--- /dev/null', `+++ ${quoted}`, '@@ -0,0 +1 @@', '+  transition: opacity 200ms;', ''].join('\n');
  assert.deepStrictEqual(analyze(diff).uiFiles, ['src/components/Médaille.tsx']);
  // git quotes a path with a quote in it even with core.quotePath off, leaving the UTF-8 raw.
  const raw = '"b/src/components/say \\"hi\\" 😀.tsx"';
  const rawDiff = ['--- /dev/null', `+++ ${raw}`, '@@ -0,0 +1 @@', '+  transition: opacity 200ms;', ''].join('\n');
  assert.deepStrictEqual(analyze(rawDiff).uiFiles, ['src/components/say "hi" 😀.tsx']);
});

test('signals: the CLI diffs against a base, counts untracked files, and needs a base without origin', async () => {
  const repo = h.mkRepo({ runbook: false });
  h.write(repo, 'src/App.tsx', 'export const App = () => null\n');
  h.commitAll(repo, 'app');
  h.runGit(repo, ['checkout', '-q', '-b', 'feature']);
  h.write(repo, 'src/App.tsx', 'export const App = () => <Toast open />\n');
  h.write(repo, 'src/new.css', '.spin { animation: spin 1s linear infinite; }\n');

  h.write(repo, 'docs/shot.png', 'not text a diff should read');
  const res = await runNode([script('signals.mjs'), '--base', 'main'], { cwd: path.join(repo, 'docs') });
  assert.strictEqual(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepStrictEqual(out.uiFiles.sort(), ['src/App.tsx', 'src/new.css']);
  assert.strictEqual(out.recommend, 'recording');
  assert.ok(out.signals.timing.hits.some((hit) => hit.signal === 'toast'));

  const noBase = await runNode([script('signals.mjs')], { cwd: repo });
  assert.strictEqual(noBase.status, 2);
  assert.match(noBase.stderr, /pass --base/);

  const piped = await runNode([script('signals.mjs'), '--diff-file', '-'], { input: diffOf('a.css', ['a:hover { color: red }']) });
  assert.strictEqual(JSON.parse(piped.stdout).recommend, 'recording');
});

// --- recorder --------------------------------------------------------------------------------

function fakePage({ chromium = true } = {}) {
  const listeners = {};
  const sent = [];
  const session = {
    on: (event, fn) => (listeners[event] = fn),
    send: async (method, params) => sent.push([method, params]),
    detach: async () => sent.push(['detach']),
  };
  let shots = 0;
  const page = {
    viewportSize: () => ({ width: 400, height: 800 }),
    evaluate: async () => 2,
    context: () => ({
      newCDPSession: async () => {
        if (!chromium) throw new Error('CDP sessions are only supported in Chromium');
        return session;
      },
    }),
    screenshot: async () => Buffer.from(`shot${shots++}`),
  };
  const frame = (n, timestamp = Date.now() / 1000) =>
    listeners['Page.screencastFrame']({ data: Buffer.from(`frame${n}`).toString('base64'), metadata: { timestamp }, sessionId: n });
  return { page, sent, frame };
}

async function waitFor(file, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${file}`);
    await sleep(20);
  }
}

function fakeLocator(boxes) {
  let i = 0;
  const clicks = [];
  return {
    clicks,
    first() {
      return this;
    },
    async boundingBox() {
      return boxes[Math.min(i++, boxes.length - 1)];
    },
    async click(options) {
      clicks.push(options);
    },
  };
}

test('recorder: records screencast frames, marks, tracks, and taps into index.json', async () => {
  const { createRecorder, SCRATCH_MARKER } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip-after');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, SCRATCH_MARKER), '');
  fs.writeFileSync(path.join(dir, 'stale.jpg'), 'old');
  const { page, sent, frame } = fakePage();
  const rec = createRecorder(page, { dir, trackInterval: 5 });
  await rec.start();
  let summary;
  try {
    assert.ok(!fs.existsSync(path.join(dir, 'stale.jpg')), 'start clears its own earlier recording');
    const params = sent.find(([m]) => m === 'Page.startScreencast')[1];
    assert.deepStrictEqual([params.maxWidth, params.maxHeight], [800, 1600], 'frames at device pixels');

    frame(1);
    const cta = fakeLocator([{ x: 10, y: 700, width: 100, height: 40 }, { x: 10, y: 600.26, width: 100, height: 40 }]);
    await rec.track('cta', cta);
    await sleep(40);
    frame(2, 12); // a timestamp from another clock is replaced with the wall clock
    const button = fakeLocator([{ x: 20, y: 30, width: 60, height: 20 }]);
    await rec.click(button, { delay: 5 });
    assert.deepStrictEqual(button.clicks, [{ delay: 5 }]);
    rec.mark('typed');
    await sleep(20);
    rec.mark('typed');
  } finally {
    summary = await rec.stop();
  }
  frame(3);
  assert.ok(!fs.existsSync(path.join(dir, '00004.jpg')), 'a frame after stop is dropped');

  assert.strictEqual(summary.frames, 4, 'a screenshot at start and stop, and the two screencast frames');
  assert.deepStrictEqual(Object.keys(summary.marks), ['start', 'typed', 'stop']);
  assert.ok(sent.some(([m]) => m === 'Page.stopScreencast'));
  assert.ok(sent.some(([m, p]) => m === 'Page.screencastFrameAck' && p.sessionId === 1), 'frames are acknowledged');

  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.strictEqual(index.version, 1);
  assert.deepStrictEqual(index.viewport, { width: 400, height: 800 });
  assert.deepStrictEqual(index.frames.map((f) => f.file), ['00000.jpg', '00001.jpg', '00002.jpg', '00003.jpg']);
  assert.deepStrictEqual(index.frames.map((f) => fs.readFileSync(path.join(dir, f.file), 'utf8')), ['shot0', 'frame1', 'frame2', 'shot1']);
  assert.ok(Math.abs(index.frames[2].t - Date.now() / 1000) < 60);
  assert.deepStrictEqual(index.tracks.cta.map((s) => s.box.y), [700, 600.5], 'only changes are kept, rounded to half pixels');
  assert.deepStrictEqual(index.taps.map(({ x, y }) => [x, y]), [[50, 40]]);
  assert.deepStrictEqual(index.marks.map((m) => m.label), ['start', 'typed', 'typed', 'stop']);
  const firstTyped = Math.round((index.marks[1].t - index.marks[0].t) * 100) / 100;
  assert.strictEqual(summary.marks.typed, firstTyped, 'the summary keeps the first mark with a label, as compose does');
});

test('recorder: other browsers fall back to timed screenshots', async (t) => {
  const { createRecorder } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip');
  const rec = createRecorder(fakePage({ chromium: false }).page, { dir, fallbackFps: 100 });
  t.after(() => rec.abort());
  await rec.start();
  await sleep(60);
  const summary = await rec.stop();
  assert.ok(summary.frames >= 2, `got ${summary.frames} frames`);
  assert.match(fs.readFileSync(path.join(dir, '00000.jpg'), 'utf8'), /^shot/);
});

test('recorder: abort stops recording without an index', async () => {
  const { createRecorder, SCRATCH_MARKER } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip');
  const { page, sent, frame } = fakePage();
  const rec = createRecorder(page, { dir });
  await rec.start();
  await rec.abort();
  rec.mark('late'); // from a listener that outlived the clip: dropped, not thrown
  frame(1);
  assert.ok(sent.some(([m]) => m === 'Page.stopScreencast'));
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['00000.jpg', SCRATCH_MARKER].sort(), 'only the start screenshot, and no index');
  await assert.rejects(rec.stop(), /not recording/);
});

test('recorder: a screenshot that never finishes does not hold up start, snapshot, or stop', async () => {
  const { createRecorder } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip');
  const { page, sent } = fakePage();
  page.screenshot = () => new Promise(() => {}); // a frozen page
  const rec = createRecorder(page, { dir });
  const began = Date.now();
  await rec.start();
  await rec.snapshot('typed');
  const summary = await rec.stop();
  assert.ok(Date.now() - began < 15_000, 'each capture gives up after a few seconds');
  assert.strictEqual(summary.frames, 0);
  assert.deepStrictEqual(Object.keys(summary.marks), ['start', 'typed', 'stop']);
  assert.ok(sent.some(([m]) => m === 'Page.stopScreencast'), 'cleanup still runs');
});

test('recorder: snapshot keeps the marked state when the screencast sends nothing', async () => {
  const { createRecorder } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip');
  const rec = createRecorder(fakePage().page, { dir });
  await rec.start();
  await assert.rejects(createRecorder(fakePage().page, { dir: `${dir}-2` }).snapshot('x'), /before rec.start/);
  await rec.snapshot('typed');
  await sleep(5); // the fake's screenshots are instant; a real one never shares the snapshot's millisecond
  const summary = await rec.stop();
  assert.strictEqual(summary.frames, 3, 'start, the snapshot, and stop each save a frame');
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  const typed = index.marks.find((m) => m.label === 'typed');
  const shown = index.frames.filter((f) => f.t <= typed.t).at(-1); // the frame compose shows at the mark
  assert.strictEqual(fs.readFileSync(path.join(dir, shown.file), 'utf8'), 'shot1', 'a still at the mark shows the snapshot');
});

test('recorder: untrack ends a track even while it is being sampled', async (t) => {
  const { createRecorder } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip');
  const rec = createRecorder(fakePage().page, { dir, trackInterval: 1 });
  t.after(() => rec.abort());
  await rec.start();
  let release;
  const slow = { first: () => slow, boundingBox: () => new Promise((r) => (release = () => r({ x: 1, y: 1, width: 1, height: 1 }))) };
  const tracking = rec.track('slow', slow);
  rec.untrack('slow');
  release();
  await tracking;
  await rec.stop();
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.deepStrictEqual(index.tracks.slow.map((s) => s.box), [null]);
});

test('recorder: a click records its tap when and where the click lands', async (t) => {
  const { createRecorder } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip');
  const rec = createRecorder(fakePage().page, { dir });
  t.after(() => rec.abort());
  await rec.start();
  let box = { x: 0, y: 0, width: 10, height: 10 };
  let enabled = false;
  let clickable;
  setTimeout(() => {
    // disabled, then moved, before it can be clicked
    box = { x: 100, y: 200, width: 10, height: 10 };
    enabled = true;
    clickable = Date.now() / 1000;
  }, 120);
  const clicks = [];
  const button = { first: () => button, boundingBox: async () => box, isEnabled: async () => enabled, click: async (o) => clicks.push(o) };
  await rec.click(button, { delay: 5 });
  assert.deepStrictEqual(clicks, [{ delay: 5 }], 'clicked once: a trial click would press it too');

  const ambiguous = { ...button, first: () => ambiguous, isEnabled: () => Promise.reject(new Error('strict mode violation')) };
  const started = Date.now();
  await rec.click(ambiguous);
  assert.ok(Date.now() - started < 1000, 'an error other than a timeout is left for the click to report');
  await rec.stop();
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.deepStrictEqual(index.taps[0] && [index.taps[0].x, index.taps[0].y], [105, 205], 'the tap is where the element is once clickable');
  assert.ok(index.taps[0].t >= clickable, 'the tap is recorded after the wait');
});

test('recorder: tracking again replaces the loop, and a slow track function keeps its box', async () => {
  const { createRecorder } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip');
  const rec = createRecorder(fakePage().page, { dir, trackInterval: 20 });
  await rec.start();
  let calls = 0;
  const cta = { first: () => cta, boundingBox: async () => (calls++, { x: 0, y: 0, width: 10, height: 10 }) };
  for (let i = 0; i < 3; i++) await rec.track('cta', cta);
  await sleep(200);
  assert.ok(calls <= 18, `${calls} samples in 200 ms at a 20 ms interval: one loop, not three`);
  await rec.track('slow', () => sleep(300).then(() => ({ x: 1, y: 2, width: 3, height: 4 })));
  await rec.stop();
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.deepStrictEqual(index.tracks.slow[0].box, { x: 1, y: 2, width: 3, height: 4 });
});

test('recorder: an element that is not on the page slows only its own track', async () => {
  const { createRecorder } = await load('recorder.mjs');
  const dir = path.join(h.mkTmpDir('sf-pv-rec-'), 'clip');
  const rec = createRecorder(fakePage().page, { dir, trackInterval: 10 });
  await rec.start();
  let y = 0;
  const moving = { first: () => moving, boundingBox: async () => ({ x: 0, y: y++, width: 10, height: 10 }) };
  const missing = { first: () => missing, boundingBox: ({ timeout }) => sleep(timeout).then(() => Promise.reject(new Error('no element'))) };
  await rec.track('missing', missing);
  await rec.track('moving', moving);
  await sleep(300);
  await rec.stop();
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.deepStrictEqual(index.tracks.missing.map((s) => s.box), [null]);
  assert.ok(index.tracks.moving.length >= 10, `the moving element was sampled ${index.tracks.moving.length} times in 300 ms`);
});

test('recorder: mark labels an object inherits are marks like any other', async () => {
  const { firstMarks } = await load('recorder.mjs');
  const marks = firstMarks([{ label: 'constructor', t: 1 }, { label: 'toString', t: 2 }, { label: 'constructor', t: 3 }]);
  assert.deepStrictEqual(Object.entries(marks), [['constructor', 1], ['toString', 2]]);
});

test('recorder: refuses misuse and directories that hold other work', async () => {
  const { createRecorder } = await load('recorder.mjs');
  assert.throws(() => createRecorder(null, { dir: 'x' }), /page/);
  assert.throws(() => createRecorder(fakePage().page, {}), /dir/);
  const rec = createRecorder(fakePage().page, { dir: path.join(h.mkTmpDir('sf-pv-rec-'), 'c') });
  await assert.rejects(rec.stop(), /not recording/);
  assert.throws(() => rec.mark('early'), /before rec\.start\(\)/);

  const repo = h.mkRepo({ runbook: false });
  await assert.rejects(createRecorder(fakePage().page, { dir: repo }).start(), /refusing to empty/);
  assert.ok(fs.existsSync(path.join(repo, '.git')));
});

test('recorder: only empties its own or empty directories, never one holding the working directory', async () => {
  const { SCRATCH_MARKER } = await load('recorder.mjs');
  const tmp = h.mkTmpDir('sf-pv-guard-');
  // The cwd sits under a `..x` segment, which a plain startsWith('..') check would miss.
  const cwd = path.join(tmp, 'a', '..x', 'b');
  h.write(cwd, 'witness', 'keep');
  h.write(tmp, `a/${SCRATCH_MARKER}`, '');
  fs.symlinkSync(path.join(tmp, 'a'), path.join(tmp, 'link'));
  h.write(tmp, `scratch/${SCRATCH_MARKER}`, '');
  h.write(tmp, 'scratch/00000.jpg', 'old');
  h.write(tmp, 'other/notes.txt', 'not ours');
  const dirs = {
    cwd: '.',
    ancestor: path.join(tmp, 'a'),
    symlink: path.join(tmp, 'link'),
    foreign: path.join(tmp, 'other'),
    ours: path.join(tmp, 'scratch'),
    inside: 'frames',
  };
  const child = `
    const { createRecorder } = await import(${JSON.stringify(pathToFileURL(script('recorder.mjs')).href)});
    const page = { viewportSize: () => null, evaluate: async () => 1, screenshot: async () => null,
      context: () => ({ newCDPSession: async () => { throw new Error('no CDP'); } }) };
    const out = {};
    for (const [name, dir] of Object.entries(${JSON.stringify(dirs)})) {
      const rec = createRecorder(page, { dir });
      out[name] = await rec.start().then(() => 'emptied', (err) => err.message);
      await rec.abort();
    }
    console.log(JSON.stringify(out));`;
  const res = await runNode(['--input-type=module', '-e', child], { cwd });
  assert.strictEqual(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  for (const name of ['cwd', 'ancestor', 'symlink', 'foreign']) assert.match(out[name], /refusing to empty/, name);
  assert.strictEqual(out.ours, 'emptied');
  assert.strictEqual(out.inside, 'emptied');
  assert.strictEqual(fs.readFileSync(path.join(cwd, 'witness'), 'utf8'), 'keep');
  assert.ok(fs.existsSync(path.join(tmp, 'other', 'notes.txt')));
  assert.deepStrictEqual(fs.readdirSync(path.join(tmp, 'scratch')), [SCRATCH_MARKER]);
});

test('harness: serveClips runs clips submitted by run-clip and reports their errors', async () => {
  const { serveClips } = await load('recorder.mjs');
  const tmp = h.mkTmpDir('sf-pv-harness-');
  const queue = path.join(tmp, 'queue');
  h.write(tmp, 'queue/.sf-pr-visuals', '');
  h.write(tmp, 'queue/1.json', '{"ok":true,"result":"left over from a previous run"}');
  h.write(tmp, 'clips/helper.mjs', 'export const twice = (n) => n * 2;\n');
  h.write(tmp, 'clips/ok.mjs', "import { twice } from './helper.mjs';\nexport default async ({ value }) => ({ doubled: twice(value) });\n");
  h.write(tmp, 'clips/boom.mjs', "export default async () => { throw new Error('clip failed on purpose'); };\n");
  h.write(tmp, 'clips/nodefault.mjs', 'export const x = 1;\n');
  h.write(tmp, 'clips/circular.mjs', 'export default async () => { const a = {}; a.a = a; return a; };\n');
  const runClip = (clip, ...args) =>
    runNode([script('run-clip.mjs'), queue, path.join(tmp, 'clips', clip), ...(args.length ? args : ['--timeout', '30'])]);

  const serving = serveClips({ queue, context: { value: 21 }, poll: 20 });
  try {
    const ok = await runClip('ok.mjs', '--timeout', '30');
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.deepStrictEqual(JSON.parse(ok.stdout), { ok: true, result: { doubled: 42 } });

    const boom = await runClip('boom.mjs');
    assert.strictEqual(boom.status, 1);
    assert.match(JSON.parse(boom.stdout).error, /clip failed on purpose/);

    h.write(tmp, 'clips/ok.mjs', 'export default async ({ value }) => value + 1;\n');
    const edited = await runClip('ok.mjs');
    assert.strictEqual(JSON.parse(edited.stdout).result, 22, 'an edited clip runs its new code');

    const nodefault = await runClip('nodefault.mjs');
    assert.strictEqual(nodefault.status, 1);
    assert.match(JSON.parse(nodefault.stdout).error, /no default export/);

    const circular = await runClip('circular.mjs');
    assert.strictEqual(circular.status, 1);
    assert.match(JSON.parse(circular.stdout).error, /not JSON-serializable/);
    const after = await runClip('ok.mjs');
    assert.strictEqual(after.status, 0, 'the harness survives a result it cannot serialize');
  } finally {
    fs.writeFileSync(path.join(queue, 'quit'), '');
    await serving;
  }
  assert.ok(!fs.existsSync(path.join(queue, 'ready')), 'a stopped harness no longer claims the queue');
  const stopped = await runClip('ok.mjs', '--timeout', '0.3');
  assert.strictEqual(stopped.status, 1);
  assert.match(stopped.stderr, /no harness/);

  const usage = await runNode([script('run-clip.mjs'), queue]);
  assert.strictEqual(usage.status, 2);
  const missing = await runClip('none.mjs');
  assert.strictEqual(missing.status, 2);
});

test('harness: run-clip needs a live harness and cancels a clip it gave up on', async () => {
  const tmp = h.mkTmpDir('sf-pv-harness-');
  const queue = path.join(tmp, 'queue');
  const clip = path.join(tmp, 'clips', 'ok.mjs');
  h.write(tmp, 'clips/ok.mjs', 'export default async () => 1;\n');
  const runClip = (timeout) => runNode([script('run-clip.mjs'), queue, clip, '--timeout', String(timeout)]);

  h.write(tmp, 'queue/ready', '999999999 1\n');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(queue, 'ready'), old, old);
  const dead = await runClip(0.3);
  assert.strictEqual(dead.status, 1);
  assert.match(dead.stderr, /no harness/, 'a ready file the harness stopped touching is ignored');

  // A live harness that has not read the request yet: the queued clip is cancelled, not run later.
  fs.writeFileSync(path.join(queue, 'ready'), `${process.pid} 1\n`);
  const late = await runClip(0.5);
  assert.strictEqual(late.status, 1);
  assert.ok(fs.existsSync(path.join(queue, '1.cancel')));

  // A harness that stops while the clip is in flight fails run-clip at once.
  const started = Date.now();
  const running = runClip(30);
  await waitFor(path.join(queue, '2.request'));
  fs.rmSync(path.join(queue, 'ready'));
  const stopped = await running;
  assert.strictEqual(stopped.status, 1);
  assert.match(stopped.stderr, /stopped before clip 2 finished/);
  assert.ok(Date.now() - started < 10_000);
});

test('harness: serveClips skips a cancelled clip and aborts recorders a clip left running', async () => {
  const { createRecorder, serveClips } = await load('recorder.mjs');
  const tmp = h.mkTmpDir('sf-pv-harness-');
  const queue = path.join(tmp, 'queue');
  const sentinel = path.join(tmp, 'ran');
  h.write(tmp, 'clips/sentinel.mjs', `import { writeFileSync } from 'node:fs';\nexport default async () => writeFileSync(${JSON.stringify(sentinel)}, '');\n`);
  h.write(tmp, 'clips/leaky.mjs', 'export default async ({ start }) => { await start(); throw new Error("forgot to stop"); };\n');
  const fake = fakePage();
  const serving = serveClips({
    queue,
    poll: 20,
    context: { start: () => createRecorder(fake.page, { dir: path.join(tmp, 'frames') }).start() },
  });
  try {
    fs.writeFileSync(path.join(queue, '1.cancel'), '');
    fs.writeFileSync(path.join(queue, '1.request'), path.join(tmp, 'clips/sentinel.mjs'));
    await waitFor(path.join(queue, '1.json'));
    const cancelled = JSON.parse(fs.readFileSync(path.join(queue, '1.json'), 'utf8'));
    assert.strictEqual(cancelled.ok, false);
    assert.match(cancelled.error, /cancelled/);
    assert.ok(!fs.existsSync(sentinel), 'a cancelled clip never runs');

    const leaky = await runNode([script('run-clip.mjs'), queue, path.join(tmp, 'clips/leaky.mjs'), '--timeout', '30']);
    assert.strictEqual(leaky.status, 1);
    assert.ok(fake.sent.some(([m]) => m === 'Page.stopScreencast'), 'the harness stopped the recorder the clip left running');
  } finally {
    fs.writeFileSync(path.join(queue, 'quit'), '');
    await serving;
  }
});

test('recorder: loadPlaywright names the directory it searched', async () => {
  const { loadPlaywright } = await load('recorder.mjs');
  const dir = h.mkTmpDir('sf-pv-nopw-');
  assert.throws(() => loadPlaywright(dir), new RegExp(`no Playwright resolvable from ${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

// --- compose ---------------------------------------------------------------------------------

// A recording with frames every 0.1 s from t0 and the given marks (seconds after t0).
function fakeRecording(root, name, { t0 = 1000, seconds = 5, marks = {}, tracks = {}, taps = [] } = {}) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const frames = [];
  for (let i = 0; i <= seconds * 10; i++) frames.push({ t: t0 + i / 10, file: `${String(i).padStart(5, '0')}.jpg` });
  const markList = [{ label: 'start', t: t0 }, ...Object.entries(marks).map(([label, s]) => ({ label, t: t0 + s })), { label: 'stop', t: t0 + seconds }];
  const index = {
    version: 1,
    viewport: { width: 400, height: 800 },
    frames,
    marks: markList,
    tracks: Object.fromEntries(Object.entries(tracks).map(([k, list]) => [k, list.map(([s, box]) => ({ t: t0 + s, box }))])),
    taps: taps.map(([s, x, y]) => ({ t: t0 + s, x, y })),
  };
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  return dir;
}

function writeSpec(root, spec) {
  const file = path.join(root, 'clip.json');
  fs.writeFileSync(file, JSON.stringify(spec));
  return file;
}

function twoSides(root) {
  fakeRecording(root, 'before', { seconds: 4, marks: { typed: 1 }, tracks: { cta: [[0, { x: 0, y: 700, width: 100, height: 40 }]] } });
  fakeRecording(root, 'after', {
    t0: 2000,
    seconds: 6,
    marks: { typed: 3, live: 4 },
    tracks: { cta: [[0, { x: 0, y: 700, width: 100, height: 40 }], [3.5, { x: 0, y: 600, width: 100, height: 40 }], [5, null]] },
    taps: [[2.9, 50, 720]],
  });
  return { before: { dir: 'before', note: 'main' }, after: { dir: 'after', note: 'this PR' } };
}

test('compose: rejects specs that name what was not recorded', async () => {
  const { loadSpec } = await load('compose.mjs');
  const root = h.mkTmpDir('sf-pv-spec-');
  const sides = twoSides(root);
  const versioned = fakeRecording(root, 'versioned');
  const index = JSON.parse(fs.readFileSync(path.join(versioned, 'index.json'), 'utf8'));
  fs.writeFileSync(path.join(versioned, 'index.json'), JSON.stringify({ ...index, version: 2 }));
  const bad = [
    [{ sides, colour: 'red' }, /unknown spec key "colour"/],
    [{ sides: {} }, /needs "sides"/],
    [{ sides: { middle: { dir: 'after' } } }, /unknown side "middle"/],
    [{ sides: { after: { dir: 'missing' } } }, /index\.json is missing/],
    [{ sides, align: 'nope' }, /before has no mark "nope" \(it has start, typed, stop\)/],
    [{ sides, captions: [{ side: 'after', text: 'x', at: 'live' }, { side: 'before', text: 'y', at: 'live' }] }, /captions\[1\]: before has no mark "live"/],
    [{ sides, highlights: [{ side: 'after', track: 'cta', kind: 'wrong' }] }, /kind must be one of/],
    [{ sides, highlights: [{ side: 'after', kind: 'fixed' }] }, /exactly one of "track" or "box"/],
    [{ sides, highlights: [{ side: 'after', track: 'balance', kind: 'fixed' }] }, /tracks "balance", which after did not record/],
    [{ sides, highlights: [{ track: 'cta', kind: 'fixed' }] }, /highlights\[0\] needs a "side"/],
    [{ sides, pauses: [{ at: 'typed', seconds: 0 }] }, /seconds must be a number/],
    [{ sides, slow: [{ from: 'live', until: 'typed', rate: 0.5 }] }, /until must come after/],
    [{ sides, slow: [{ from: 'typed', until: 'live', side: 'after' }] }, /slow\[0\]\.rate is required/],
    [{ sides, pauses: [{ at: 'typed' }] }, /pauses\[0\]\.seconds is required/],
    [{ sides: { after: { dir: 'versioned' } } }, /index version 2/],
    [{ sides, layout: 'grid' }, /layout must be/],
  ];
  for (const [spec, message] of bad) assert.throws(() => loadSpec(writeSpec(root, spec)), message, JSON.stringify(spec));
});

test('compose: sides line up on the align mark and pauses, slow segments, and the hold are badged frames', async () => {
  const { loadSpec, buildTimeline } = await load('compose.mjs');
  const root = h.mkTmpDir('sf-pv-spec-');
  const spec = loadSpec(writeSpec(root, {
    sides: twoSides(root),
    align: 'typed',
    lead: 2,
    fps: 10,
    hold: 1,
    pauses: [{ at: 'typed', seconds: 2 }],
    slow: [{ from: 'typed', until: 'live', rate: 0.5 }],
  }));
  const tl = buildTimeline(spec);
  // The lead shrinks to the earliest align mark (before types at 1 s), so both start 1 s before it.
  // Spans are seconds after each side's start.
  assert.deepStrictEqual(tl.spans, { before: { begin: 0, end: 4 }, after: { begin: 2, end: 6 } });
  assert.strictEqual(tl.duration, 4);
  const paused = tl.frames.filter((f) => f.badge.startsWith('Paused'));
  assert.strictEqual(paused.length, 20);
  assert.ok(paused.every((f) => f.tau === 1));
  assert.deepStrictEqual(paused.slice(0, 3).map((f) => f.dwell), [0, 0.1, 0.2]);
  const slow = tl.frames.filter((f) => f.badge === '0.5× speed');
  assert.strictEqual(slow.length, 20, 'one second at half speed takes twenty frames');
  const held = tl.frames.slice(-10);
  assert.ok(held.every((f) => f.tau === 4 && f.badge === ''));
  assert.strictEqual(tl.frames.length, 10 + 20 + 20 + 20 + 1 + 10);

  const byNumber = buildTimeline(loadSpec(writeSpec(root, { sides: twoSides(root), align: 1, lead: 0 })));
  assert.deepStrictEqual(byNumber.spans, { before: { begin: 1, end: 4 }, after: { begin: 1, end: 6 } }, 'align takes seconds too');
});

test('compose: with real epoch times at the default fps, a pause lands on its frame', async () => {
  const { loadSpec, buildTimeline } = await load('compose.mjs');
  const root = h.mkTmpDir('sf-pv-epoch-');
  fakeRecording(root, 'after', { t0: 1762300000.123, seconds: 3 });
  const tl = buildTimeline(loadSpec(writeSpec(root, { sides: { after: { dir: 'after' } }, lead: 0, pauses: [{ at: 2, seconds: 1 }] })));
  const first = tl.frames.findIndex((f) => f.badge.startsWith('Paused'));
  assert.strictEqual(first, 24, 'at 12 fps the pause follows the frames from 0 to 23/12 s');
  assert.strictEqual(tl.frames[first].tau, 2);
  assert.strictEqual(tl.frames[first - 1].tau, 23 / 12);
});

test('compose: each side shows its frame, timer, latest caption, tracked highlights, and taps', async () => {
  const { loadSpec, buildTimeline, sideState } = await load('compose.mjs');
  const root = h.mkTmpDir('sf-pv-spec-');
  const spec = loadSpec(writeSpec(root, {
    sides: twoSides(root),
    align: 'typed',
    lead: 1,
    timer: { label: 's since reload' },
    captions: [
      { side: 'after', at: 'start', text: 'Loading' },
      { side: 'after', at: 'typed', until: 'live', text: 'Held' },
    ],
    highlights: [
      { side: 'after', track: 'cta', at: 'typed', until: 'live', kind: 'fixed', label: 'Held until read' },
      { side: 'after', box: { x: 1, y: 2, width: 3, height: 4 }, at: 1, kind: 'note' },
    ],
  }));
  const tl = buildTimeline(spec);
  const at = (tau, opts) => sideState(spec, tl, 'after', tau, opts);

  const preTyped = at(0.92); // after-side clip time 2.92
  assert.strictEqual(preTyped.file, path.join(root, 'after', '00029.jpg'));
  assert.strictEqual(preTyped.timer, '2.9 s since reload');
  assert.strictEqual(preTyped.caption, 'Loading');
  assert.deepStrictEqual(preTyped.highlights.map((x) => x.kind), ['note']);
  assert.deepStrictEqual(preTyped.taps, [{ x: 50, y: 720, p: 0.03 }]);

  const held = at(1.1); // 3.1: the highlight is appearing, on the box sampled at 0 s
  assert.strictEqual(held.caption, 'Held');
  const fixed = held.highlights.find((x) => x.kind === 'fixed');
  assert.deepStrictEqual([fixed.y, fixed.appear, fixed.label], [700, 0.33, 'Held until read']);
  assert.strictEqual(at(1.1, { dwell: 1 }).highlights.find((x) => x.kind === 'fixed').appear, 1, 'a pause finishes the animation');
  assert.strictEqual(at(1.1, { still: true }).highlights.find((x) => x.kind === 'fixed').appear, 1);
  assert.strictEqual(at(1.6).highlights.find((x) => x.kind === 'fixed').y, 600, 'the box follows its track');

  const live = at(2.5); // 4.5: past "until", so the caption falls back and the highlight is gone
  assert.strictEqual(live.caption, 'Loading');
  assert.deepStrictEqual(live.highlights.map((x) => x.kind), ['note']);
  assert.deepStrictEqual(live.taps, []);

  // The shorter before side holds its last frame once its clip ends.
  assert.strictEqual(sideState(spec, tl, 'before', 3.9).file, path.join(root, 'before', '00039.jpg'));
  assert.strictEqual(sideState(spec, tl, 'before', 99).file, path.join(root, 'before', '00040.jpg'));
});

test('compose: a still shows each side at its own mark, unclamped, and a side without it follows the side with it', async () => {
  const { buildTimeline, loadSpec, resolveStill } = await load('compose.mjs');
  const root = h.mkTmpDir('sf-pv-still-');
  fakeRecording(root, 'before', { seconds: 6, marks: { form: 0.5, error: 2, typed: 3 } });
  fakeRecording(root, 'after', { t0: 2000, seconds: 6, marks: { form: 1, typed: 4, live: 5 } });
  const spec = loadSpec(writeSpec(root, { sides: { before: { dir: 'before' }, after: { dir: 'after' } }, align: 'typed' }));
  const timeline = buildTimeline(spec); // a 1 s lead: before's video starts at 2 s, after's at 3 s
  assert.deepStrictEqual(resolveStill(spec, timeline, 'typed'), { before: 1, after: 1 });
  assert.deepStrictEqual(resolveStill(spec, timeline, 'form'), { before: -1.5, after: -2 }, 'a mark before the video keeps its moment');
  assert.deepStrictEqual(resolveStill(spec, timeline, 'error'), { before: 0, after: 0 }, 'only before has it');
  assert.deepStrictEqual(resolveStill(spec, timeline, 'live'), { before: 2, after: 2 }, 'only after has it');
  assert.deepStrictEqual(resolveStill(spec, timeline, '2'), { before: 0, after: -1 }, "a number is seconds after each side's start");
  assert.throws(() => resolveStill(spec, timeline, 'nope'), /no mark "nope"/);
});

test('compose: --check prints the timeline, and a bad spec exits 2', async () => {
  const root = h.mkTmpDir('sf-pv-spec-');
  const spec = writeSpec(root, { sides: twoSides(root), align: 'typed' });
  const ok = await runNode([script('compose.mjs'), spec, '--check']);
  assert.strictEqual(ok.status, 0, ok.stderr);
  const report = JSON.parse(ok.stdout);
  assert.deepStrictEqual(report.marks.after, { start: 0, typed: 3, live: 4, stop: 6 });
  assert.ok(report.frames > 0);

  const bad = await runNode([script('compose.mjs'), writeSpec(root, { sides: twoSides(root), align: 'nope' }), '--check']);
  assert.strictEqual(bad.status, 2);
  assert.match(bad.stderr, /no mark "nope"/);
  const usage = await runNode([script('compose.mjs'), '--check']);
  assert.strictEqual(usage.status, 2);
});

function findFfmpeg() {
  for (const bin of [process.env.FFMPEG, 'ffmpeg'].filter(Boolean)) {
    if (spawnSync(bin, ['-version']).status === 0) return bin;
  }
  return null;
}

const PLAYWRIGHT_FROM = process.env.SF_TEST_PLAYWRIGHT_FROM;
const FFMPEG = findFfmpeg();
test('end to end: record a page, then compose a video and a still', {
  skip: !PLAYWRIGHT_FROM || !FFMPEG ? 'set SF_TEST_PLAYWRIGHT_FROM and install ffmpeg to run' : false,
  timeout: 120_000,
}, async () => {
  const { createRecorder, launchChromium, loadPlaywright } = await load('recorder.mjs');
  const root = h.mkTmpDir('sf-pv-e2e-');
  const browser = await launchChromium(loadPlaywright(PLAYWRIGHT_FROM));
  try {
    for (const side of ['before', 'after']) {
      const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
      await page.setContent(`<button style="margin:200px 40px;padding:20px">${side}</button>
        <div id="s" style="height:40px;background:${side === 'after' ? 'teal' : 'gray'}"></div>`);
      const rec = createRecorder(page, { dir: path.join(root, side) });
      await rec.start();
      await rec.track('button', page.locator('button'));
      await rec.click(page.locator('button'));
      rec.mark('clicked');
      await page.evaluate(() => (document.getElementById('s').style.width = '50%'));
      await page.waitForTimeout(600);
      await rec.stop();
      await page.close();
    }
  } finally {
    await browser.close();
  }
  const spec = writeSpec(root, {
    title: 'A button',
    sides: { before: { dir: 'before' }, after: { dir: 'after' } },
    align: 'clicked',
    highlights: [{ side: 'after', track: 'button', at: 'start', kind: 'fixed', label: 'Teal now' }],
    captions: [{ side: 'before', at: 'clicked', text: 'Clicked' }],
    pauses: [{ at: 'clicked', seconds: 0.5 }],
  });
  const env = { ...process.env, SF_PLAYWRIGHT_FROM: PLAYWRIGHT_FROM, FFMPEG };
  h.write(root, 'clip.frames/keep.txt', 'not the composer\'s');
  const refused = spawnSync('node', [script('compose.mjs'), spec], { encoding: 'utf8', env });
  assert.strictEqual(refused.status, 2);
  assert.match(refused.stderr, /refusing to replace .*clip\.frames/);
  assert.ok(fs.existsSync(path.join(root, 'clip.frames', 'keep.txt')), 'a directory compose did not make is left alone');
  fs.rmSync(path.join(root, 'clip.frames'), { recursive: true });
  const video = spawnSync('node', [script('compose.mjs'), spec], { encoding: 'utf8', env });
  assert.strictEqual(video.status, 0, video.stderr);
  const report = JSON.parse(video.stdout);
  assert.ok(report.outputs.gif.bytes > 0);
  const h264 = /\blib(x264|openh264)\b/.test(spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout);
  if (h264) {
    assert.ok(report.outputs.mp4.bytes > 0);
    assert.deepStrictEqual(report.warnings, []);
  } else assert.match(report.warnings.join(), /no H\.264 encoder/);
  assert.ok(!fs.existsSync(path.join(root, 'clip.frames')), 'its frames are removed');

  const still = (specFile, out) => {
    const res = spawnSync('node', [script('compose.mjs'), specFile, '--still', 'clicked', '--out', path.join(root, out)], { encoding: 'utf8', env });
    assert.strictEqual(res.status, 0, res.stderr);
    return fs.readFileSync(path.join(root, `${out}.png`));
  };
  const marked = still(spec, 'marked');
  assert.strictEqual(marked.subarray(1, 4).toString(), 'PNG');
  const original = JSON.parse(fs.readFileSync(spec, 'utf8'));
  const plain = still(writeSpec(root, { ...original, highlights: [] }), 'plain');
  assert.ok(!marked.equals(plain), 'the highlight is drawn');
  const issue = still(writeSpec(root, { ...original, highlights: [{ ...original.highlights[0], kind: 'issue' }] }), 'issue');
  assert.ok(!marked.equals(issue), 'kinds are drawn differently');
});

// --- publish ---------------------------------------------------------------------------------

test('publish: names with non-ASCII characters can be published again', async () => {
  const { repo, media } = mkRemote();
  const accented = path.join(path.dirname(media('home.gif')), 'café.gif');
  fs.writeFileSync(accented, 'bytes');
  for (const file of [accented, media('home.gif')]) {
    const res = publishCli(repo, ['--branch', 'x-pr-assets', '--push', file]);
    assert.strictEqual(res.status, 0, res.stderr);
  }
});

test('publish: builds commit-pinned URLs for GitHub and GitLab remotes', async () => {
  const { fileUrl } = await load('publish.mjs');
  const c = 'abc123';
  assert.strictEqual(fileUrl('https://github.com/acme/app.git', c, 'rec/a b.gif'), 'https://github.com/acme/app/blob/abc123/rec/a%20b.gif?raw=true');
  assert.strictEqual(fileUrl('git@github.com:acme/app.git', c, 'a.gif'), 'https://github.com/acme/app/blob/abc123/a.gif?raw=true');
  assert.strictEqual(fileUrl('ssh://git@github.example.com:2222/acme/app', c, 'a.gif'), 'https://github.example.com/acme/app/blob/abc123/a.gif?raw=true');
  assert.strictEqual(fileUrl('https://token@github.com/acme/app', c, 'a.gif'), 'https://github.com/acme/app/blob/abc123/a.gif?raw=true');
  assert.strictEqual(fileUrl('git@gitlab.com:group/sub/app.git', c, 'a.png'), 'https://gitlab.com/group/sub/app/-/raw/abc123/a.png');
  assert.strictEqual(fileUrl('/srv/git/app.git', c, 'a.gif'), null);
  const aliases = (host) => ({ 'github.com-work': 'github.com' })[host] ?? host;
  assert.strictEqual(fileUrl('git@github.com-work:acme/app.git', c, 'a.gif', aliases), 'https://github.com/acme/app/blob/abc123/a.gif?raw=true');
  assert.strictEqual(fileUrl('https://github.com-work/acme/app', c, 'a.gif', () => 'never'), 'https://github.com-work/acme/app/blob/abc123/a.gif?raw=true', 'web URLs are not SSH aliases');
  assert.strictEqual(fileUrl('git@gh-443:acme/app.git', c, 'a.gif', () => 'ssh.github.com'), 'https://github.com/acme/app/blob/abc123/a.gif?raw=true', 'an SSH endpoint maps to its web host');
  assert.strictEqual(fileUrl('git@github.com:acme/app.git', c, 'a.gif', () => 'never'), 'https://github.com/acme/app/blob/abc123/a.gif?raw=true', 'a known web host is not resolved');
  assert.strictEqual(fileUrl('https://bitbucket.org/acme/app.git', c, 'a.gif'), null);
});

// An `ssh` on PATH that answers -G for one alias and serves `root` as the remote for git.
function fakeSsh(root) {
  const bin = h.mkTmpDir('sf-pv-ssh-');
  const ssh = path.join(bin, 'ssh');
  fs.writeFileSync(ssh, `#!/bin/sh
if [ "$1" = "-G" ]; then
  [ "$2" = "github.com-work" ] && { echo "hostname github.com"; exit 0; }
  exit 255
fi
for last; do :; done
cd ${JSON.stringify(root)} && exec sh -c "$last"
`);
  fs.chmodSync(ssh, 0o755);
  return { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_SSH_VARIANT: 'ssh' };
}

test('publish: SSH aliases resolve through ssh -G, in the module and the CLI', async () => {
  const root = h.mkTmpDir('sf-pv-sshroot-');
  const env = fakeSsh(root);
  const child = `
    const { sshHostname } = await import(${JSON.stringify(pathToFileURL(script('publish.mjs')).href)});
    console.log(JSON.stringify([sshHostname('github.com-work'), sshHostname('unknown-alias')]));`;
  const res = await runNode(['--input-type=module', '-e', child], { env });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.deepStrictEqual(JSON.parse(res.stdout), ['github.com', 'unknown-alias']);

  const bare = path.join(root, 'acme', 'app.git');
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  h.runGit(root, ['init', '-q', '--bare', '-b', 'main', bare]);
  const repo = h.mkRepo({ runbook: false });
  h.runGit(repo, ['remote', 'add', 'origin', 'git@github.com-work:acme/app.git']);
  const media = path.join(h.mkTmpDir('sf-pv-media-'), 'home.gif');
  fs.writeFileSync(media, 'gif bytes');
  const cli = spawnSync('node', [script('publish.mjs'), '--branch', 'x-pr-assets', '--push', media], { cwd: repo, encoding: 'utf8', env });
  assert.strictEqual(cli.status, 0, cli.stderr);
  const out = JSON.parse(cli.stdout);
  assert.strictEqual(out.pushed, true);
  assert.strictEqual(out.files[0].url, `https://github.com/acme/app/blob/${out.commit}/home.gif?raw=true`);
});

test('publish: a GIF links to its MP4, and other media stands alone', async () => {
  const { markdown } = await load('publish.mjs');
  const f = (p) => ({ path: p, url: `u/${p}` });
  assert.deepStrictEqual(markdown([f('r/home.gif'), f('r/home.mp4'), f('r/shot.png'), f('r/lone.mp4'), { path: 'x.gif', url: null }]), [
    '[![home](u/r/home.gif)](u/r/home.mp4)',
    '![shot](u/r/shot.png)',
    'u/r/lone.mp4',
  ]);
});

function mkRemote() {
  const bare = h.mkTmpDir('sf-pv-remote-');
  h.runGit(bare, ['init', '-q', '--bare', '-b', 'main']);
  const repo = h.mkRepo({ runbook: false });
  h.runGit(repo, ['remote', 'add', 'origin', bare]);
  h.runGit(repo, ['push', '-q', 'origin', 'main']);
  h.runGit(repo, ['checkout', '-q', '-b', 'feature']);
  const media = h.mkTmpDir('sf-pv-media-');
  for (const name of ['home.gif', 'home.mp4', 'shot.png']) fs.writeFileSync(path.join(media, name), `bytes of ${name}`);
  fs.writeFileSync(path.join(media, 'notes.txt'), 'not media');
  return { bare, repo, media: (name) => path.join(media, name) };
}

function publishCli(repo, args) {
  return spawnSync('node', [script('publish.mjs'), ...args], { cwd: repo, encoding: 'utf8' });
}

test('publish: commits to an assets branch on top of its tip without touching the checkout', async () => {
  const { bare, repo, media } = mkRemote();
  const statusBefore = h.runGit(repo, ['status', '--porcelain']);
  const branch = 'feature-pr-assets';

  const local = publishCli(repo, ['--branch', branch, '--dir', 'recordings', media('home.gif'), media('home.mp4')]);
  assert.strictEqual(local.status, 0, local.stderr);
  assert.strictEqual(JSON.parse(local.stdout).pushed, false);
  assert.strictEqual(h.runGit(bare, ['branch', '--list', branch]).trim(), '', 'nothing leaves without --push');

  const first = JSON.parse(publishCli(repo, ['--branch', branch, '--dir', 'recordings', '--push', media('home.gif'), media('home.mp4')]).stdout);
  assert.strictEqual(first.pushed, true);
  assert.deepStrictEqual(first.files.map((f) => f.path), ['recordings/home.gif', 'recordings/home.mp4']);
  assert.strictEqual(h.runGit(bare, ['rev-parse', branch]).trim(), first.commit);
  assert.strictEqual(h.runGit(bare, ['show', `${first.commit}:recordings/home.gif`]), 'bytes of home.gif');

  const second = JSON.parse(publishCli(repo, ['--branch', branch, '--dir', 'recordings', '--push', media('shot.png')]).stdout);
  assert.strictEqual(h.runGit(bare, ['rev-parse', `${second.commit}^`]).trim(), first.commit, 'the new commit builds on the tip');
  assert.deepStrictEqual(h.runGit(bare, ['ls-tree', '-r', '--name-only', second.commit]).trim().split('\n'), [
    'recordings/home.gif', 'recordings/home.mp4', 'recordings/shot.png',
  ]);

  const again = JSON.parse(publishCli(repo, ['--branch', branch, '--dir', 'recordings', '--push', media('shot.png')]).stdout);
  assert.strictEqual(again.commit, second.commit, 'republishing the same bytes makes no commit');
  assert.strictEqual(again.pushed, true);

  assert.strictEqual(h.runGit(repo, ['status', '--porcelain']), statusBefore);
  assert.strictEqual(h.runGit(repo, ['symbolic-ref', '--short', 'HEAD']).trim(), 'feature');
  assert.strictEqual(h.runGit(repo, ['ls-files']).trim(), 'README.md');
});

test("publish: stores media byte for byte, whatever the repo's clean filters", async () => {
  const { bare, repo, media } = mkRemote();
  h.write(repo, '.git/info/attributes', '*.gif filter=up\n');
  h.runGit(repo, ['config', 'filter.up.clean', 'tr a-z A-Z']);
  const res = publishCli(repo, ['--branch', 'x-pr-assets', '--push', media('home.gif')]);
  assert.strictEqual(res.status, 0, res.stderr);
  assert.strictEqual(h.runGit(bare, ['show', `${JSON.parse(res.stdout).commit}:home.gif`]), 'bytes of home.gif');
});

test('publish: refuses branches that are not media-only and files that are not media', async () => {
  const { repo, media } = mkRemote();
  const refused = [
    [['--branch', 'feature', media('home.gif')], /checked-out branch/],
    [['--branch', 'main', media('home.gif')], /default branch/],
    [['--branch', 'x-pr-assets', media('notes.txt')], /not a media file/],
    [['--branch', 'x-pr-assets', '--dir', '../up', media('home.gif')], /inside the branch/],
    [['--branch', 'x-pr-assets'], /at least one file/],
    [[media('home.gif')], /--branch is required/],
  ];
  const other = path.join(h.mkTmpDir('sf-pv-media-'), 'home.gif');
  fs.writeFileSync(other, 'another capture');
  refused.push([['--branch', 'x-pr-assets', media('home.gif'), other], /would both publish as home\.gif/]);
  for (const [args, message] of refused) {
    const res = publishCli(repo, args);
    assert.strictEqual(res.status, 2, args.join(' '));
    assert.match(res.stderr, message);
  }
  h.runGit(repo, ['push', '-q', 'origin', 'feature:code-branch']);
  const code = publishCli(repo, ['--branch', 'code-branch', '--push', media('home.gif')]);
  assert.strictEqual(code.status, 2);
  assert.match(code.stderr, /holds files that are not media \(README\.md\)/);
});
