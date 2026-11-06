// recorder: records a Playwright page for a before/after clip, as timestamped frames plus the
// moments, element positions, and taps that compose.mjs draws. Clip scripts import it by path and
// pass their own page. Chromium pages are recorded with the DevTools screencast, which keeps every
// repaint; other browsers fall back to timed screenshots. references/recording.md has the API.
//
// <dir>/index.json holds { version, viewport, frames, marks, tracks, taps }: times are epoch
// seconds, boxes and taps are CSS pixels in the viewport, and frame files are relative to <dir>.

import {
  existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const INDEX_VERSION = 1;
export const SCRATCH_MARKER = '.sf-pr-visuals';
const ABORT_WAIT_MS = 3000;
const SAMPLE_MS = 200;
const SETTLE_POLL_MS = 50;
const CLICK_TIMEOUT_MS = 30_000; // Playwright's default
export const HEARTBEAT_MS = 2000;

const now = () => Date.now() / 1000;
const halfPixel = (v) => Math.round(v * 2) / 2;
const active = new Set();

/** Label to time, where the first mark with a label wins. Has no prototype, so `in` sees only marks. */
export function firstMarks(marks) {
  const out = Object.create(null);
  for (const m of marks) if (!(m.label in out)) out[m.label] = m.t;
  return out;
}

/** Each mark's seconds after the start mark, to the hundredth, as recorder and compose report them. */
export function sinceStart(marks) {
  return Object.fromEntries(Object.entries(marks).map(([label, t]) => [label, Math.round((t - marks.start) * 100) / 100]));
}

/** Settles with `promise`, or with null after `ms`, without a timer left to hold the process open. */
function within(ms, promise) {
  let timer;
  const timeout = new Promise((r) => (timer = setTimeout(r, ms, null)));
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The recorder and the harness empty their directory first, so they only empty one they made
// (it holds SCRATCH_MARKER) or one that is empty, and never one that holds the working directory.
function emptyScratchDir(dir) {
  let target = dir;
  if (existsSync(dir)) {
    target = realpathSync(dir);
    const fromTarget = relative(target, realpathSync(process.cwd()));
    const holdsCwd = fromTarget === '' || (fromTarget !== '..' && !fromTarget.startsWith(`..${sep}`) && !isAbsolute(fromTarget));
    const entries = readdirSync(target);
    if (holdsCwd || (entries.length && !entries.includes(SCRATCH_MARKER))) {
      throw new Error(`refusing to empty ${dir}: give the recorder and the harness new or empty directories`);
    }
    rmSync(target, { recursive: true, force: true });
  }
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, SCRATCH_MARKER), '');
}

async function boxOf(target) {
  try {
    // A track function takes the time it needs, in its own loop. A Locator's timeout covers only the
    // wait for the element, not reading its box, so a stuck page is bounded here.
    const raw = typeof target === 'function'
      ? await target()
      : await within(SAMPLE_MS + 50, (target.first ? target.first() : target).boundingBox({ timeout: SAMPLE_MS }));
    if (!raw) return null;
    return { x: halfPixel(raw.x), y: halfPixel(raw.y), width: halfPixel(raw.width), height: halfPixel(raw.height) };
  } catch {
    return null;
  }
}

const sameBox = (a, b) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

/**
 * Waits until a Locator is visible, enabled, and holding still, as Playwright does before a click,
 * without touching the page (a trial click presses it), and returns its box: null if it never shows.
 * An error such as a strict-mode violation ends the wait, for the click to report.
 */
async function settledBox(locator, limit) {
  const deadline = limit ? Date.now() + limit : Infinity;
  let last = null;
  for (;;) {
    const box = await boxOf(locator);
    if (box && sameBox(box, last)) {
      const enabled = await Promise.resolve(locator.isEnabled?.({ timeout: SAMPLE_MS }) ?? true).catch((err) => err);
      if (enabled === true || (enabled instanceof Error && enabled.name !== 'TimeoutError')) return box;
    }
    if (Date.now() >= deadline) return box;
    last = box;
    await sleep(SETTLE_POLL_MS);
  }
}

export function createRecorder(page, { dir, quality = 85, trackInterval = 100, fallbackFps = 8 } = {}) {
  if (!page) throw new Error('createRecorder needs a Playwright page');
  if (!dir) throw new Error('createRecorder needs a dir');
  const root = resolve(dir);
  const frames = [];
  const marks = [];
  const tracks = {};
  const taps = [];
  const targets = new Map(); // name to { target }, a new entry for each track() call
  const loops = [];
  let viewport = null;
  let cdp = null;
  let recording = false;
  let started = false;

  function saveFrame(buffer, t) {
    const file = `${String(frames.length).padStart(5, '0')}.jpg`;
    writeFileSync(join(root, file), buffer);
    frames.push({ t, file });
  }

  async function sampleTrack(name, entry) {
    const box = await boxOf(entry.target);
    if (targets.get(name) !== entry) return; // untracked or replaced while sampling
    const list = (tracks[name] ??= []);
    const last = list[list.length - 1];
    if (!last || !sameBox(last.box, box)) list.push({ t: now(), box });
  }

  // One loop per track() call, so an element that is missing slows only its own samples.
  async function trackLoop(name, entry) {
    for (;;) {
      await sleep(trackInterval);
      if (!recording || targets.get(name) !== entry) return;
      await sampleTrack(name, entry);
    }
  }

  async function halt() {
    recording = false;
    active.delete(rec);
    // A screenshot stuck on a frozen page must not hold up the harness.
    await within(ABORT_WAIT_MS, Promise.all(loops));
    if (cdp) {
      await cdp.send('Page.stopScreencast').catch(() => {});
      await cdp.detach().catch(() => {});
    }
  }

  // A screenshot of the page as it is now. The screencast sends frames only when the page
  // repaints, and late, so start, stop, and snapshot take one to be sure of the state. One a
  // frozen page never finishes is given up, so the clip and its cleanup still end.
  async function capture() {
    const t = now();
    const buffer = await within(ABORT_WAIT_MS, page.screenshot({ type: 'jpeg', quality }).catch(() => null));
    if (buffer && recording) saveFrame(buffer, t);
    return t;
  }

  async function screenshotLoop() {
    while (recording) {
      await capture();
      await sleep(1000 / fallbackFps);
    }
  }

  function addMark(label, t) {
    if (!started) throw new Error(`cannot mark "${label}" before rec.start()`);
    // A late mark, from a listener or a promise that outlived the clip, is dropped.
    if (recording) marks.push({ label, t });
  }

  const rec = {
    async start() {
      if (started) throw new Error('recorder already started');
      started = true;
      emptyScratchDir(root);
      viewport = page.viewportSize?.() ??
        (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })).catch(() => null));
      try {
        cdp = await page.context().newCDPSession(page);
      } catch {
        cdp = null;
      }
      recording = true;
      active.add(rec);
      if (cdp) {
        const dpr = await page.evaluate(() => devicePixelRatio).catch(() => 1);
        cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
          // The swap timestamp is epoch seconds; anything far off is a different clock.
          const swap = metadata?.timestamp;
          const t = swap && Math.abs(swap - now()) < 60 ? swap : now();
          if (recording) saveFrame(Buffer.from(data, 'base64'), t);
          if (!viewport && metadata?.deviceWidth) {
            viewport = { width: metadata.deviceWidth, height: metadata.deviceHeight };
          }
          cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
        });
        const size = viewport
          ? { maxWidth: Math.round(viewport.width * dpr), maxHeight: Math.round(viewport.height * dpr) }
          : {};
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality, everyNthFrame: 1, ...size });
      } else {
        loops.push(screenshotLoop());
      }
      for (const [name, entry] of targets) loops.push(trackLoop(name, entry));
      await capture();
      rec.mark('start');
      return rec;
    },

    /** Names this moment, for captions, highlights, alignment, and pauses in the compose spec. */
    mark(label) {
      addMark(label, now());
    },

    /** Marks this moment and saves a screenshot of it, so a still at the mark shows this state. */
    async snapshot(label) {
      if (!started) throw new Error(`cannot mark "${label}" before rec.start()`);
      addMark(label, await capture());
    },

    /** Follows an element's box (a Locator, or an async function returning a box or null). */
    async track(name, target) {
      const entry = { target };
      targets.set(name, entry);
      if (recording) loops.push(trackLoop(name, entry));
      await sampleTrack(name, entry);
    },

    untrack(name) {
      targets.delete(name);
      const list = (tracks[name] ??= []);
      list.push({ t: now(), box: null });
    },

    /** Records a tap at (x, y) in CSS pixels without touching the page. */
    tap(x, y) {
      taps.push({ t: now(), x: halfPixel(x), y: halfPixel(y) });
    },

    /** Clicks a Locator and records a tap where and when the click lands. */
    async click(locator, options = {}) {
      // Scroll first so the tap lands where the click will, without waiting longer than the click.
      const scrolled = options.force
        ? locator.evaluate?.((el) => el.scrollIntoView({ block: 'center', inline: 'center' }))
        : locator.scrollIntoViewIfNeeded?.({ timeout: Math.min(options.timeout ?? 1000, 1000) });
      await scrolled?.catch(() => {});
      // Unless forced, wait for the element as the click will, so the tap is not recorded early.
      const box = options.force ? await boxOf(locator) : await settledBox(locator, options.timeout ?? CLICK_TIMEOUT_MS);
      if (box) {
        const at = options.position ?? { x: box.width / 2, y: box.height / 2 };
        rec.tap(box.x + at.x, box.y + at.y);
      }
      await locator.click(options);
    },

    async stop() {
      if (!recording) throw new Error('recorder is not recording');
      await capture();
      rec.mark('stop');
      await halt();
      // Screenshots and screencast frames are saved as they arrive; compose looks frames up by time.
      frames.sort((a, b) => a.t - b.t);
      const index = { version: INDEX_VERSION, viewport, frames, marks, tracks, taps };
      writeFileSync(join(root, 'index.json'), `${JSON.stringify(index, null, 1)}\n`);
      const first = firstMarks(marks);
      return {
        dir: root,
        frames: frames.length,
        seconds: Math.round((first.stop - first.start) * 10) / 10,
        marks: sinceStart(first),
      };
    },

    /** Stops recording without writing index.json, for a clip that failed. */
    async abort() {
      if (recording) await halt();
    },
  };
  return rec;
}

/**
 * Runs clip modules submitted by run-clip.mjs until <queue>/quit exists. Each clip's default export
 * is called with `context` (the harness's pages, helpers, and anything else it shares); its return
 * value or error is written back for run-clip, and a recorder it left running is aborted. Clears the
 * queue on start; <queue>/ready is touched every few seconds while it serves.
 */
export async function serveClips({ queue, context = {}, poll = 250, log = () => {} }) {
  const dir = resolve(queue);
  emptyScratchDir(dir);
  const ready = join(dir, 'ready');
  writeFileSync(ready, `${process.pid} ${Date.now()}\n`);
  const heartbeat = setInterval(() => {
    const t = new Date();
    try {
      utimesSync(ready, t, t);
    } catch {}
  }, HEARTBEAT_MS);
  log(`serving clips from ${dir}`);
  try {
    for (let n = 1; !existsSync(join(dir, 'quit')); ) {
      const request = join(dir, `${n}.request`);
      const clip = existsSync(request) ? readFileSync(request, 'utf8').trim() : '';
      if (!clip) {
        await sleep(poll);
        continue;
      }
      let out;
      if (existsSync(join(dir, `${n}.cancel`))) {
        out = { ok: false, error: 'cancelled: run-clip stopped waiting before the clip started' };
      } else {
        log(`clip ${n}: ${clip}`);
        out = await runClip(clip, n, context);
        for (const rec of [...active]) await rec.abort();
      }
      out = writeResult(dir, n, out);
      log(`clip ${n}: ${out.ok ? 'ok' : 'failed'}`);
      n++;
    }
  } finally {
    clearInterval(heartbeat);
    rmSync(ready, { force: true });
  }
  log('quit');
}

/** Writes a clip's result for run-clip; returns what was written. */
function writeResult(dir, n, out) {
  let text;
  try {
    text = JSON.stringify(out, null, 2);
  } catch (err) {
    out = { ok: false, error: `clip result is not JSON-serializable: ${err.message}` };
    text = JSON.stringify(out, null, 2);
  }
  writeFileSync(join(dir, `${n}.json.tmp`), `${text}\n`);
  renameSync(join(dir, `${n}.json.tmp`), join(dir, `${n}.json`));
  return out;
}

async function runClip(clip, n, context) {
  try {
    // The query re-imports an edited clip; modules it imports stay cached for the session.
    const mod = await import(`${pathToFileURL(clip).href}?run=${n}-${Date.now()}`);
    if (typeof mod.default !== 'function') throw new Error(`${clip} has no default export function`);
    return { ok: true, result: (await mod.default(context)) ?? null };
  } catch (err) {
    return { ok: false, error: String(err?.stack ?? err) };
  }
}

/** Requires Playwright from `fromDir` (default SF_PLAYWRIGHT_FROM or the working directory). */
export function loadPlaywright(fromDir = process.env.SF_PLAYWRIGHT_FROM || process.cwd()) {
  const require = createRequire(join(resolve(fromDir), 'noop.js'));
  for (const name of ['playwright', '@playwright/test', 'playwright-core']) {
    try {
      return require(name);
    } catch (err) {
      if (err?.code !== 'MODULE_NOT_FOUND') throw err;
    }
  }
  throw new Error(
    `no Playwright resolvable from ${resolve(fromDir)}; pass the directory of a package that depends on playwright or @playwright/test`,
  );
}

/** Launches Chromium from that Playwright, falling back to an installed Chrome. */
export async function launchChromium(playwright, options = {}) {
  try {
    return await playwright.chromium.launch(options);
  } catch (err) {
    try {
      return await playwright.chromium.launch({ ...options, channel: 'chrome' });
    } catch {
      throw err;
    }
  }
}
