#!/usr/bin/env node
// compose: turns before/after clips recorded with recorder.mjs into one side-by-side video (MP4 and
// a GIF that loops) or one annotated still (PNG), with each side labeled and timed, captions under
// it, highlights around the elements that changed, and a ring where each tap landed. Chromium draws
// every frame, so text and outlines stay sharp; ffmpeg encodes the video. Needs Node 18+, the
// consuming project's Playwright, and ffmpeg for video (not for --still or --check).
//
// Usage: node compose.mjs <spec.json> [--out <prefix>] [--still <mark|seconds>] [--check]
//                         [--playwright <dir>] [--ffmpeg <path>] [--keep-frames]
//
//   --out          output path without extension (default: the spec's path without .json)
//   --still        render each side at its own mark (a side without it follows the side with it),
//                  or a number of seconds after each side's start, as <out>.png
//   --check        validate the spec and recordings and print the timeline; draws nothing
//   --playwright   directory to resolve Playwright from (default SF_PLAYWRIGHT_FROM or the cwd)
//   --ffmpeg       ffmpeg binary (default FFMPEG, then ffmpeg on PATH)
//   --keep-frames  keep the drawn frames in <out>.frames, which the next run replaces
//
// The spec is JSON, with paths relative to the spec file; references/recording.md documents it.
// Each side keeps real time, and the shorter side holds its last frame.
//
// Prints a JSON report on stdout. Exit codes: 0 success, 1 rendering or encoding failed, 2 bad
// usage or an invalid spec.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { INDEX_VERSION, firstMarks, launchChromium, loadPlaywright, sinceStart } from './recorder.mjs';

const KIND_COLORS = {
  issue: '#e53935',
  removed: '#e53935',
  fixed: '#2e9e4f',
  added: '#2e9e4f',
  changed: '#f59e0b',
  note: '#1e88e5',
};
const KINDS = Object.keys(KIND_COLORS);
const SIDES = ['before', 'after'];
const SIDE_DEFAULTS = {
  before: { label: 'Before', color: '#c62828' },
  after: { label: 'After', color: '#2e7d32' },
};
const TOP_KEYS = ['title', 'sides', 'align', 'lead', 'hold', 'timer', 'width', 'layout', 'fps', 'gifWidth', 'captions', 'highlights', 'pauses', 'slow', 'taps'];
const APPEAR = 0.3;
const TAP = 0.7;
const FRAMES_MARKER = '.sf-compose-frames';
const GITHUB_IMAGE_LIMIT = 10 * 1024 * 1024;
const SLOW_TO_LOAD = 5 * 1024 * 1024;

const fail = (msg) => {
  throw new Error(msg);
};

function number(value, name, { min = -Infinity, max = Infinity, fallback } = {}) {
  if (value === undefined) {
    if (fallback === undefined) fail(`${name} is required`);
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${name} must be a number from ${min} to ${max}`);
  }
  return value;
}

function readIndex(dir) {
  const path = join(dir, 'index.json');
  if (!existsSync(path)) fail(`no recording at ${dir} (index.json is missing)`);
  const index = JSON.parse(readFileSync(path, 'utf8'));
  if (index.version !== undefined && index.version !== INDEX_VERSION) {
    fail(`${path} is index version ${index.version}; this compose reads version ${INDEX_VERSION}`);
  }
  if (!Array.isArray(index.frames) || !index.frames.length) fail(`${path} has no frames`);
  if (!Array.isArray(index.marks)) fail(`${path} has no marks`);
  const byTime = [...index.frames].sort((a, b) => a.t - b.t);
  const marks = firstMarks(index.marks);
  if (!('start' in marks)) marks.start = byTime[0].t;
  if (!('stop' in marks)) marks.stop = byTime[byTime.length - 1].t;
  // Times become seconds after the start mark: epoch seconds lose the precision a frame step needs.
  const base = marks.start;
  const since = (t) => t - base;
  for (const label in marks) marks[label] = since(marks[label]);
  const tracks = Object.create(null);
  for (const [name, list] of Object.entries(index.tracks ?? {})) tracks[name] = list.map((s) => ({ ...s, t: since(s.t) }));
  return {
    frames: byTime.map((f) => ({ t: since(f.t), file: resolve(dir, f.file) })),
    marks,
    viewport: index.viewport ?? null,
    tracks,
    taps: (index.taps ?? []).map((tap) => ({ ...tap, t: since(tap.t) })),
  };
}

export function loadSpec(specPath) {
  const base = dirname(resolve(specPath));
  let raw;
  try {
    raw = JSON.parse(readFileSync(specPath, 'utf8'));
  } catch (err) {
    fail(`cannot read spec ${specPath}: ${err.message}`);
  }
  for (const key of Object.keys(raw)) if (!TOP_KEYS.includes(key)) fail(`unknown spec key "${key}"`);
  if (!raw.sides || typeof raw.sides !== 'object') fail('spec needs "sides" with "before", "after", or both');
  for (const key of Object.keys(raw.sides)) if (!SIDES.includes(key)) fail(`unknown side "${key}"`);
  const keys = SIDES.filter((s) => raw.sides[s]);
  if (!keys.length) fail('spec needs "sides" with "before", "after", or both');

  const sides = {};
  for (const key of keys) {
    const s = raw.sides[key];
    if (typeof s.dir !== 'string') fail(`sides.${key}.dir must be a path`);
    const dir = resolve(base, s.dir);
    const viewport = s.viewport ?? null;
    if (viewport && !(viewport.width > 0 && viewport.height > 0)) fail(`sides.${key}.viewport needs width and height`);
    const index = readIndex(dir);
    sides[key] = {
      key,
      label: s.label ?? SIDE_DEFAULTS[key].label,
      note: s.note ?? '',
      color: SIDE_DEFAULTS[key].color,
      ...index,
      viewport: viewport ?? index.viewport,
    };
  }

  const spec = {
    title: raw.title ?? '',
    keys,
    sides,
    align: raw.align ?? 'start',
    lead: number(raw.lead, 'lead', { min: 0, fallback: 1 }),
    hold: number(raw.hold, 'hold', { min: 0, max: 30, fallback: 1.5 }),
    fps: number(raw.fps, 'fps', { min: 1, max: 60, fallback: 12 }),
    gifWidth: number(raw.gifWidth, 'gifWidth', { min: 0, fallback: 0 }),
    width: number(raw.width, 'width', { min: 120, max: 2000, fallback: 0 }),
    layout: raw.layout ?? 'auto',
    taps: raw.taps ?? true,
    timer: raw.timer === false ? false : { from: raw.timer?.from ?? 'start', label: raw.timer?.label ?? 's' },
  };
  if (!['auto', 'row', 'column'].includes(spec.layout)) fail('layout must be auto, row, or column');

  const sideOf = (item, where, fallback) => {
    const side = item.side ?? fallback;
    if (!side) fail(`${where} needs a "side"`);
    if (!sides[side]) fail(`${where} names side "${side}", which the spec does not record`);
    return side;
  };
  const refSide = sides.after ? 'after' : keys[0];
  spec.refSide = refSide;

  for (const key of keys) {
    sides[key].alignAt = resolveMark(sides[key], spec.align, 'align');
    if (spec.timer) sides[key].timerFrom = resolveMark(sides[key], spec.timer.from, 'timer.from');
  }
  spec.captions = (raw.captions ?? []).map((c, i) => {
    const where = `captions[${i}]`;
    const side = sideOf(c, where);
    if (typeof c.text !== 'string' || !c.text) fail(`${where} needs "text"`);
    return { side, text: c.text, at: resolveMark(sides[side], c.at ?? 'start', where), until: c.until === undefined ? Infinity : resolveMark(sides[side], c.until, where) };
  });
  spec.highlights = (raw.highlights ?? []).map((h, i) => {
    const where = `highlights[${i}]`;
    const side = sideOf(h, where);
    if (!KINDS.includes(h.kind)) fail(`${where}.kind must be one of ${KINDS.join(', ')}`);
    if (!h.track === !h.box) fail(`${where} needs exactly one of "track" or "box"`);
    if (h.track && !sides[side].tracks[h.track]) fail(`${where} tracks "${h.track}", which ${side} did not record`);
    if (h.box && !['x', 'y', 'width', 'height'].every((k) => typeof h.box[k] === 'number')) fail(`${where}.box needs x, y, width, and height`);
    if (!sides[side].viewport && h.box) fail(`${where} uses a box, but ${side} has no viewport; set sides.${side}.viewport`);
    return {
      side,
      kind: h.kind,
      label: h.label ?? '',
      track: h.track,
      box: h.box,
      at: resolveMark(sides[side], h.at ?? 'start', where),
      until: h.until === undefined ? Infinity : resolveMark(sides[side], h.until, where),
    };
  });
  spec.pauses = (raw.pauses ?? []).map((p, i) => {
    const where = `pauses[${i}]`;
    const side = sideOf(p, where, refSide);
    return { side, at: resolveMark(sides[side], p.at, where), seconds: number(p.seconds, `${where}.seconds`, { min: 0.1, max: 30 }) };
  });
  spec.slow = (raw.slow ?? []).map((s, i) => {
    const where = `slow[${i}]`;
    const side = sideOf(s, where, refSide);
    const rate = number(s.rate, `${where}.rate`, { min: 0.05, max: 1 });
    const from = resolveMark(sides[side], s.from, where);
    const until = resolveMark(sides[side], s.until, where);
    if (!(until > from)) fail(`${where}.until must come after its from`);
    return { side, from, until, rate };
  });
  return spec;
}

function resolveMark(side, ref, where) {
  if (typeof ref === 'number') return side.marks.start + ref;
  if (typeof ref !== 'string') fail(`${where}: a mark is a label or a number of seconds`);
  if (!(ref in side.marks)) {
    fail(`${where}: ${side.key} has no mark "${ref}" (it has ${Object.keys(side.marks).join(', ')})`);
  }
  return side.marks[ref];
}

/**
 * Each side's span, and the composite frames as clip time (tau), badge, and dwell. The lead is
 * capped at the earliest align offset, so every side starts the same time before its align mark.
 */
export function buildTimeline(spec) {
  const lead = Math.max(0, Math.min(spec.lead, ...spec.keys.map((k) => spec.sides[k].alignAt - spec.sides[k].marks.start)));
  const spans = {};
  for (const k of spec.keys) {
    const side = spec.sides[k];
    const begin = side.alignAt - lead;
    spans[k] = { begin, end: Math.max(begin, side.marks.stop) };
  }
  const duration = Math.max(...spec.keys.map((k) => spans[k].end - spans[k].begin));
  const tauOf = (side, t) => t - spans[side].begin;
  const pauses = spec.pauses.map((p) => ({ tau: tauOf(p.side, p.at), seconds: p.seconds, done: false })).sort((a, b) => a.tau - b.tau);
  const slow = spec.slow.map((s) => ({ from: tauOf(s.side, s.from), until: tauOf(s.side, s.until), rate: s.rate }));

  const frames = [];
  const emit = (tau, badge, dwell = 0) => frames.push({ tau: Math.min(tau, duration), badge, dwell });
  // Clip time counts frames since the rate last changed, so it meets marks instead of drifting.
  let tau = 0;
  let origin = 0;
  let steps = 0;
  let rate = 1;
  for (;;) {
    for (const p of pauses) {
      if (p.done || p.tau > tau + 1e-9) continue;
      p.done = true;
      const badge = `Paused ${p.seconds} s (timers stopped)`;
      const count = Math.round(p.seconds * spec.fps);
      for (let i = 0; i < count; i++) emit(Math.max(0, p.tau), badge, i / spec.fps);
    }
    const seg = slow.find((s) => tau >= s.from && tau < s.until);
    emit(tau, seg ? `${seg.rate}× speed` : '');
    if (tau >= duration) break;
    const segRate = seg ? seg.rate : 1;
    if (segRate !== rate) [origin, steps, rate] = [tau, 0, segRate];
    steps++;
    tau = Math.min(duration, origin + (steps * rate) / spec.fps);
  }
  const held = Math.round(spec.hold * spec.fps);
  for (let i = 0; i < held; i++) emit(duration, '', i / spec.fps);
  return { spans, duration, frames };
}

function latest(list, t) {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found === -1 ? null : list[found];
}

/**
 * What one side shows at clip time tau: its frame, timer, caption, highlights (boxes in viewport
 * CSS pixels), and taps. `dwell` is time spent paused at tau, which only animations advance;
 * `still` shows highlights fully drawn.
 */
export function sideState(spec, timeline, key, tau, { still = false, dwell = 0 } = {}) {
  const side = spec.sides[key];
  const { begin, end } = timeline.spans[key];
  const t = Math.min(begin + tau, end);
  const frame = latest(side.frames, t) ?? side.frames[0];
  const live = (item) => item.side === key && item.at <= t && t < item.until;
  const caption = spec.captions.filter(live).sort((a, b) => b.at - a.at)[0]?.text ?? '';
  const highlights = [];
  for (const h of spec.highlights.filter(live)) {
    const box = h.box ?? latest(side.tracks[h.track], t)?.box ?? null;
    if (!box) continue;
    const appear = still ? 1 : Math.min(1, (t - h.at + dwell) / APPEAR);
    highlights.push({ kind: h.kind, label: h.label, ...box, appear: Math.round(appear * 100) / 100 });
  }
  const taps = spec.taps
    ? side.taps
      .filter((tap) => tap.t <= t && t - tap.t + dwell < TAP)
      .map((tap) => ({ x: tap.x, y: tap.y, p: Math.round(((t - tap.t + dwell) / TAP) * 100) / 100 }))
    : [];
  const timer = spec.timer ? `${(t - side.timerFrom).toFixed(1)} ${spec.timer.label}` : '';
  return { file: frame.file, timer, caption, highlights, taps };
}

function findFfmpeg(explicit) {
  for (const bin of [explicit, process.env.FFMPEG, 'ffmpeg'].filter(Boolean)) {
    const res = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (res.status === 0) return { bin, encoders: res.stdout };
  }
  return null;
}

function ffmpeg(bin, args) {
  const res = spawnSync(bin, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`ffmpeg failed: ${(res.stderr || res.error || '').toString().trim()}`);
}

const PAGE = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}
body{background:#f5f5f7;color:#1a1a1a;font:14px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue","Liberation Sans",Arial,sans-serif}
#stage{display:inline-block;padding:14px 16px 10px;position:relative}
#title{font-weight:700;font-size:18px;margin-bottom:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sides{display:flex;gap:16px}#sides.column{flex-direction:column}
.head{display:flex;align-items:baseline;gap:8px;margin-bottom:6px;white-space:nowrap}
.name{font-weight:800;font-size:19px;letter-spacing:.02em;text-transform:uppercase}
.note{color:#5f6368;font-size:13px;overflow:hidden;text-overflow:ellipsis}
.timer{margin-left:auto;color:#3c4043;font-size:13px;font-variant-numeric:tabular-nums}
.panel{position:relative;overflow:hidden;border-radius:6px;outline:2px solid var(--c);outline-offset:1px;background:#000}
.panel img{display:block;width:100%;height:100%}
.caption{height:40px;margin-top:8px;font-weight:700;font-size:14px;color:var(--c);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.hl{position:absolute;border:3px solid var(--k);border-radius:8px;box-shadow:0 0 0 1px rgba(255,255,255,.9),inset 0 0 0 1px rgba(255,255,255,.6),0 0 0 4px rgba(0,0,0,.15)}
.hl.removed{border-style:dashed}
.lbl{position:absolute;background:var(--k);color:#fff;font-weight:700;font-size:12px;line-height:16px;padding:2px 7px;border-radius:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 1px 3px rgba(0,0,0,.35)}
.tap{position:absolute;border-radius:50%;border:3px solid #fff;box-shadow:0 0 0 2px rgba(0,0,0,.45),inset 0 0 0 2px rgba(0,0,0,.25)}
#badge{position:absolute;top:10px;right:16px;background:#202124;color:#fff;font-weight:700;font-size:13px;padding:4px 10px;border-radius:6px}
#badge:empty{display:none}
</style><div id="stage"><div id="title"></div><div id="sides"></div><div id="badge"></div></div>
<script>
let KIND={};
const $=(t,c,p)=>{const e=document.createElement(t);if(c)e.className=c;if(p)p.append(e);return e};
let sides={};
window.setup=(cfg)=>{
  KIND=cfg.kinds;
  const title=document.getElementById('title');title.textContent=cfg.title;title.style.display=cfg.title?'':'none';
  const host=document.getElementById('sides');host.className=cfg.layout;host.textContent='';
  for(const s of cfg.sides){
    const el=$('div','side',host);el.style.setProperty('--c',s.color);el.style.width=s.width+'px';
    const head=$('div','head',el);const name=$('span','name',head);name.textContent=s.label;name.style.color=s.color;
    const note=$('span','note',head);note.textContent=s.note;const timer=$('span','timer',head);
    const panel=$('div','panel',el);panel.style.width=s.width+'px';panel.style.height=s.height+'px';
    const img=$('img','',panel);const layer=$('div','',panel);const caption=$('div','caption',el);
    sides[s.key]={timer,img,layer,caption,scale:s.scale,width:s.width,height:s.height};
  }
  const st=document.getElementById('stage').getBoundingClientRect();
  return {width:Math.ceil(st.width),height:Math.ceil(st.height)};
};
window.naturalSize=async(src)=>{const i=new Image();i.src=src;await i.decode();return {width:i.naturalWidth,height:i.naturalHeight}};
window.render=async(state)=>{
  document.getElementById('badge').textContent=state.badge;
  const waits=[];
  for(const [key,s] of Object.entries(state.sides)){
    const v=sides[key];v.timer.textContent=s.timer;v.caption.textContent=s.caption;
    if(v.img.dataset.src!==s.src){v.img.dataset.src=s.src;v.img.src=s.src;waits.push(v.img.decode().catch(()=>{}))}
    v.layer.textContent='';
    for(const h of s.highlights){
      const k=KIND[h.kind],pad=4,x=h.x*v.scale-pad,y=h.y*v.scale-pad,w=h.width*v.scale+2*pad,hh=h.height*v.scale+2*pad;
      const box=$('div','hl '+h.kind,v.layer);box.style.cssText='--k:'+k+';left:'+x+'px;top:'+y+'px;width:'+w+'px;height:'+hh+'px;opacity:'+h.appear+';transform:scale('+(1+.12*(1-h.appear))+')';
      if(!h.label)continue;
      const l=$('div','lbl',v.layer);l.textContent=h.label;l.style.cssText='--k:'+k+';max-width:'+(v.width-8)+'px;opacity:'+h.appear;
      const lw=l.offsetWidth,lh=l.offsetHeight;
      const top=y-lh-4>=2?y-lh-4:(y+hh+4+lh<=v.height-2?y+hh+4:y+4);
      l.style.left=Math.max(4,Math.min(x,v.width-lw-4))+'px';l.style.top=top+'px';
    }
    for(const t of s.taps){
      const r=10+18*t.p,el=$('div','tap',v.layer);
      el.style.cssText='left:'+(t.x*v.scale-r)+'px;top:'+(t.y*v.scale-r)+'px;width:'+2*r+'px;height:'+2*r+'px;opacity:'+(1-t.p);
    }
  }
  await Promise.all(waits);
};
</script>`;

/**
 * Draws the frames with Chromium: one PNG per composite frame, and the composite's size. `still`
 * draws one frame instead, with each side at its own clip time.
 */
async function draw(spec, timeline, work, { playwrightFrom, still }) {
  const playwright = loadPlaywright(playwrightFrom);
  const browser = await launchChromium(playwright);
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: 1 });
    const html = join(work, 'compose.html');
    writeFileSync(html, PAGE);
    await page.goto(pathToFileURL(html).href);
    const src = (file) => pathToFileURL(file).href;

    const sides = [];
    for (const key of spec.keys) {
      const side = spec.sides[key];
      const natural = await page.evaluate((s) => window.naturalSize(s), src(side.frames[0].file));
      const viewport = side.viewport ?? natural;
      const portrait = natural.height >= natural.width;
      const width = spec.width || Math.min(viewport.width, portrait ? 420 : 800);
      sides.push({
        key,
        label: side.label,
        note: side.note,
        color: side.color,
        width,
        height: Math.round((width * natural.height) / natural.width),
        scale: width / viewport.width,
        portrait,
      });
    }
    const layout = spec.layout === 'auto' ? (sides.every((s) => s.portrait) ? 'row' : 'column') : spec.layout;
    const size = await page.evaluate((cfg) => window.setup(cfg), { title: spec.title, layout, sides, kinds: KIND_COLORS });
    await page.setViewportSize(size);
    // Video frames are only encoded, so they take a faster, larger, still lossless capture.
    const cdp = await page.context().newCDPSession(page);

    const frames = still === undefined ? timeline.frames : [{ badge: '', dwell: 0 }];
    const files = [];
    let previous = '';
    for (const [i, f] of frames.entries()) {
      const state = { badge: f.badge, sides: {} };
      for (const key of spec.keys) {
        const tau = still === undefined ? f.tau : still[key];
        const s = sideState(spec, timeline, key, tau, { still: still !== undefined, dwell: f.dwell });
        state.sides[key] = { ...s, src: src(s.file) };
      }
      const file = join(work, `${String(i).padStart(5, '0')}.png`);
      const signature = JSON.stringify(state);
      if (signature === previous) copyFileSync(files[files.length - 1], file);
      else {
        await page.evaluate((st) => window.render(st), state);
        if (still !== undefined) await page.screenshot({ path: file, type: 'png' }); // published as is: compress well
        else {
          const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
          writeFileSync(file, Buffer.from(data, 'base64'));
        }
        previous = signature;
      }
      files.push(file);
    }
    return { files, size };
  } finally {
    await browser.close();
  }
}

/**
 * The clip time to draw each side at for --still: a number is seconds after each side's start, as
 * elsewhere in the spec; a mark is each side's own, and a side without it follows the side with it.
 * Not clamped to the video's window, so a mark before the align lead still shows its own moment.
 */
export function resolveStill(spec, timeline, ref) {
  const n = Number(ref);
  const at = ref !== '' && Number.isFinite(n) ? n : ref;
  const has = (k) => typeof at === 'number' || at in spec.sides[k].marks;
  const lead = spec.keys.find(has) ?? spec.refSide; // when no side has it, resolving it throws
  const tau = (k) => resolveMark(spec.sides[k], at, '--still') - timeline.spans[k].begin;
  return Object.fromEntries(spec.keys.map((k) => [k, tau(has(k) ? k : lead)]));
}

/** Empties <out>.frames for drawing, refusing a directory compose did not make. */
function framesDir(out) {
  const work = `${out}.frames`;
  if (existsSync(work)) {
    const entries = readdirSync(work);
    if (entries.length && !entries.includes(FRAMES_MARKER)) {
      fail(`refusing to replace ${work}, which compose did not make; pass another --out`);
    }
    rmSync(work, { recursive: true, force: true });
  }
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, FRAMES_MARKER), '');
  return work;
}

function parseArgs(argv) {
  const opts = { spec: undefined, out: undefined, still: undefined, check: false, playwright: undefined, ffmpeg: undefined, keepFrames: false };
  const args = [...argv];
  const value = (flag) => {
    if (!args.length) fail(`${flag} needs a value`);
    return args.shift();
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--out') opts.out = value(arg);
    else if (arg === '--still') opts.still = value(arg);
    else if (arg === '--check') opts.check = true;
    else if (arg === '--playwright') opts.playwright = value(arg);
    else if (arg === '--ffmpeg') opts.ffmpeg = value(arg);
    else if (arg === '--keep-frames') opts.keepFrames = true;
    else if (arg.startsWith('--') || opts.spec) fail(`unknown argument: ${arg}`);
    else opts.spec = arg;
  }
  if (!opts.spec) fail('usage: compose.mjs <spec.json> [--out <prefix>] [--still <mark|seconds>] [--check]');
  return opts;
}

async function main() {
  let opts;
  let spec;
  let timeline;
  let still;
  let ff = null;
  let out;
  let work;
  try {
    opts = parseArgs(process.argv.slice(2));
    spec = loadSpec(opts.spec);
    timeline = buildTimeline(spec);
    if (opts.still !== undefined) still = resolveStill(spec, timeline, opts.still);
    else if (!opts.check) {
      ff = findFfmpeg(opts.ffmpeg);
      if (!ff) {
        fail('no ffmpeg found; pass --ffmpeg or set FFMPEG (brew, apt, or dnf install ffmpeg; after pip install imageio-ffmpeg, pass the path imageio_ffmpeg.get_ffmpeg_exe() returns)');
      }
    }
    if (!opts.check) {
      out = resolve(opts.out ?? opts.spec.replace(/\.json$/i, ''));
      work = framesDir(out);
    }
  } catch (err) {
    process.stderr.write(`compose: ${err.message}\n`);
    process.exit(2);
  }
  const report = {
    seconds: Math.round((timeline.frames.length / spec.fps) * 10) / 10,
    frames: timeline.frames.length,
    marks: Object.fromEntries(spec.keys.map((k) => [k, sinceStart(spec.sides[k].marks)])),
    outputs: {},
    warnings: [],
  };
  if (opts.check) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  try {
    const { files, size } = await draw(spec, timeline, work, { playwrightFrom: opts.playwright, still });
    report.size = size;
    if (still !== undefined) {
      copyFileSync(files[0], `${out}.png`);
      report.outputs.png = { path: `${out}.png`, bytes: statSync(`${out}.png`).size };
      report.frames = 1;
      report.seconds = 0;
    } else {
      encode(spec, ff, work, out, report);
    }
  } catch (err) {
    process.stderr.write(`compose: ${err.stack ?? err}\n`);
    process.exitCode = 1;
    return;
  } finally {
    if (!opts.keepFrames) rmSync(work, { recursive: true, force: true });
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

function encode(spec, ff, work, out, report) {
  const input = ['-framerate', String(spec.fps), '-i', join(work, '%05d.png')];
  const codec = /\blibx264\b/.test(ff.encoders)
    ? ['-c:v', 'libx264', '-crf', '20', '-preset', 'slow']
    : /\blibopenh264\b/.test(ff.encoders)
      ? ['-c:v', 'libopenh264', '-b:v', '3M']
      : null;
  if (codec) {
    ffmpeg(ff.bin, [...input, '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', ...codec, '-pix_fmt', 'yuv420p', '-movflags', '+faststart', `${out}.mp4`]);
    report.outputs.mp4 = { path: `${out}.mp4`, bytes: statSync(`${out}.mp4`).size };
  } else {
    report.warnings.push('this ffmpeg has no H.264 encoder, so only the GIF was written');
  }
  const scale = spec.gifWidth ? `scale=${spec.gifWidth}:-1:flags=lanczos,` : '';
  const palette = 'split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle';
  ffmpeg(ff.bin, [...input, '-vf', `${scale}${palette}`, `${out}.gif`]);
  const gif = statSync(`${out}.gif`).size;
  report.outputs.gif = { path: `${out}.gif`, bytes: gif };
  if (gif > GITHUB_IMAGE_LIMIT) report.warnings.push("the GIF is over GitHub's 10 MB image limit: lower fps or gifWidth, or trim the clip");
  else if (gif > SLOW_TO_LOAD) report.warnings.push('the GIF is over 5 MB and will load slowly: consider a lower fps or gifWidth');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
