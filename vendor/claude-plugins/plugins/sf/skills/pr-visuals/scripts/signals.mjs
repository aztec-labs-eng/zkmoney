#!/usr/bin/env node
// signals: reads a change's diff and reports the evidence for how a reviewer should see it, so the
// pr-visuals skill can choose between a before/after screen recording, before/after screenshots,
// and no UI visual. Dependency-free (Node 18+). The agent makes the final call from the request
// and the diff; this only gathers the evidence the same way every time.
//
// Usage: node signals.mjs [--base <ref>] [--diff-file <path|->] [--repo <dir>]
//
//   --base       compare the working tree (tracked changes plus untracked files) with the merge
//                base of <ref> and HEAD. Default: the remote's default branch (origin/HEAD).
//   --diff-file  read a unified diff instead of running git.
//
// Only UI files count: components, templates, and stylesheets, minus tests and stories. Each added
// or removed line is matched against four kinds of signal:
//
//   motion       animation, transitions, shimmer, skeletons, spinners
//   timing       a state that appears, holds, or clears over time: loading, pending, toasts
//   interaction  hover, focus, drag, gestures, keyboard
//   flow         navigation, submission, a sheet or dialog opening: several steps or screens
//
// A strong signal on its own recommends a recording; weak signals recommend one only when two or
// more kinds appear. Any other UI change recommends screenshots, and a change with no UI file
// recommends none.
//
// Prints JSON on stdout. Exit codes: 0 success, 2 bad usage or git failure.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const UI_EXT = /\.(tsx|jsx|vue|svelte|astro|html?|css|scss|sass|less|styl|pcss)$/i;
const SCRIPT_EXT = /\.(ts|js|mjs|cjs)$/i;
const UI_DIR = /(^|\/)(components?|ui|views?|screens?|pages?|routes?|layouts?|features?|app|styles?|theme)\//i;
const UI_NAME = /\.(copy|styles?|css)\.(ts|js)$/i;
const NOT_UI = /(^|\/)(__tests__|__mocks__|tests?|e2e|spec|cypress|playwright|fixtures?)\/|\.(test|spec|stories|story)\.[^/]+$|\.d\.ts$/i;

// [kind, strong, label, pattern]
const PATTERNS = [
  ['motion', true, '@keyframes', /@keyframes\b/],
  ['motion', true, 'CSS animation', /(^|[\s;{])animation(-[a-z]+)?\s*:/],
  ['motion', true, 'CSS transition', /(^|[\s;{])transition(-[a-z]+)?\s*:/],
  ['motion', true, 'animation class', /["'`\s](animate-[a-z-]+|transition(-[a-z]+)?|duration-\d+)(?=["'`\s])/],
  ['motion', true, 'animation library', /framer-motion|react-spring|<motion\.|\bAnimatePresence\b|\bAnimated\.|\buseAnimation\b/],
  ['motion', true, 'scripted animation', /\.animate\(|requestAnimationFrame/],
  ['motion', true, 'shimmer, skeleton, or spinner', /shimmer|skeleton|spinner/i],
  ['motion', true, 'reduced motion', /prefers-reduced-motion/],
  ['timing', true, 'aria-busy', /aria-busy/],
  ['timing', true, 'Suspense fallback', /<Suspense\b|\bfallback=/],
  ['timing', true, 'timer', /\bset(Timeout|Interval)\(/],
  ['timing', true, 'debounce or throttle', /\b(debounce|throttle)/i],
  ['timing', true, 'toast', /\btoast/i],
  ['timing', true, 'progress', /role=["']progressbar|<progress\b|\bProgress[A-Z]?\w*\b/],
  ['timing', true, 'optimistic update', /\boptimistic/i],
  ['timing', false, 'loading or pending state', /\b(is)?(Loading|Pending|Fetching|Submitting|Busy)\b|(?<![-\w])(loading|pending|busy)\b/],
  ['timing', false, 'polling or countdown', /\bpoll(ing)?\b|\bcountdown\b/i],
  ['interaction', true, 'hover or focus style', /:(hover|focus(-visible|-within)?|active)\b/],
  ['interaction', true, 'pointer handler', /\bon(MouseEnter|MouseLeave|MouseOver|PointerEnter|PointerLeave|PointerDown|Hover)\b/],
  ['interaction', true, 'drag and drop', /\bon(Drag\w*|Drop)\b|\bdraggable\b/],
  ['interaction', true, 'gesture', /\bswipe|\bgesture|\bonTouch\w*/i],
  ['interaction', false, 'keyboard handler', /\bonKey(Down|Up|Press)\b/],
  ['interaction', false, 'focus handler', /\bon(Focus|Blur)\b/],
  ['interaction', false, 'scroll', /\bonScroll\b|\bscroll(IntoView|To|By)\(/],
  ['interaction', false, 'disabled state', /\bdisabled\b/],
  ['interaction', false, 'expanded state', /aria-expanded/],
  ['flow', true, 'navigation', /\bnavigate\(|\buseNavigate\b|\brouter\.(push|replace)\b|\bredirect\(|\bhistory\.(push|replace)\b|<(Route|Navigate|Redirect)\b/],
  ['flow', true, 'form submission', /\bonSubmit\b|type=["']submit["']/],
  ['flow', true, 'steps or wizard', /\b(stepper|wizard)\b|\b(next|prev(ious)?|current)Step\b|\bsetStep\(/i],
  ['flow', false, 'sheet, modal, or dialog', /<\w*(Sheet|Modal|Dialog|Drawer|Popover)\b|\brole=["']dialog/],
  ['flow', false, 'link', /<Link\b|\bhref=/],
  ['flow', false, 'open state', /\bset(Is)?Open\(|\bisOpen\b|\bopen=\{/],
];
const KINDS = ['motion', 'timing', 'interaction', 'flow'];
const MAX_HITS = 8;

export function isUiFile(path) {
  if (NOT_UI.test(path)) return false;
  if (UI_EXT.test(path)) return true;
  return SCRIPT_EXT.test(path) && (UI_DIR.test(path) || UI_NAME.test(path));
}

// A path as git writes it in a diff header, where unusual characters are C-quoted ("M\303\251.tsx").
function unquotePath(p) {
  if (!(p.length > 1 && p.startsWith('"') && p.endsWith('"'))) return p;
  const escapes = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  const chars = [...p.slice(1, -1)]; // code points, so characters outside the BMP stay whole
  const bytes = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== '\\') {
      bytes.push(...Buffer.from(chars[i]));
    } else if (/[0-7]/.test(chars[i + 1])) {
      bytes.push(parseInt(chars.slice(i + 1, i + 4).join(''), 8));
      i += 3;
    } else {
      i++;
      bytes.push(escapes[chars[i]] ?? chars[i].charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

// Parses a unified diff into { path, line, sign, text } for each added or removed line. Hunk
// counts decide where a hunk ends, so a removed line that starts with "--" is not a file header.
export function parseDiff(diff) {
  const lines = [];
  let path = null;
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of diff.split(/\r?\n/)) {
    if (oldLeft > 0 || newLeft > 0) {
      if (raw.startsWith('+')) {
        lines.push({ path, line: newLine++, sign: '+', text: raw.slice(1) });
        newLeft--;
      } else if (raw.startsWith('-')) {
        lines.push({ path, line: oldLine++, sign: '-', text: raw.slice(1) });
        oldLeft--;
      } else if (raw.startsWith(' ') || raw === '') {
        oldLine++;
        newLine++;
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    if (raw.startsWith('diff --git ')) path = null;
    else if (raw.startsWith('--- ') || raw.startsWith('+++ ')) {
      const p = unquotePath(raw.slice(4).replace(/\t.*$/, '').trim());
      if (p !== '/dev/null') path = p.replace(/^[ab]\//, '');
    } else {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
      if (hunk && path) {
        oldLine = Number(hunk[1]);
        oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
        newLine = Number(hunk[3]);
        newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      }
    }
  }
  return lines;
}

export function analyze(diff) {
  const changed = parseDiff(diff);
  const files = [...new Set(changed.map((c) => c.path))];
  const uiFiles = files.filter(isUiFile);
  const ui = new Set(uiFiles);
  const signals = Object.fromEntries(KINDS.map((k) => [k, { strong: 0, weak: 0, hits: [] }]));
  const seen = new Set();
  for (const c of changed) {
    if (!ui.has(c.path)) continue;
    for (const [kind, strong, label, pattern] of PATTERNS) {
      if (!pattern.test(c.text)) continue;
      // A pattern counts once per file, however many of its lines match.
      const key = `${c.path}\0${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const s = signals[kind];
      s[strong ? 'strong' : 'weak']++;
      if (s.hits.length < MAX_HITS) {
        s.hits.push({ file: c.path, line: c.line, sign: c.sign, signal: label, strong, text: c.text.trim().slice(0, 120) });
      }
    }
  }
  return { uiFiles, signals, ...recommend(uiFiles, signals) };
}

function recommend(uiFiles, signals) {
  if (!uiFiles.length) {
    return { recommend: 'none', why: 'no UI file changed' };
  }
  const strong = KINDS.filter((k) => signals[k].strong > 0);
  if (strong.length) {
    return { recommend: 'recording', why: `strong ${strong.join(', ')} signal${strong.length > 1 ? 's' : ''}` };
  }
  const weak = KINDS.filter((k) => signals[k].weak > 0);
  if (weak.length >= 2) {
    return { recommend: 'recording', why: `weak signals of ${weak.length} kinds: ${weak.join(', ')}` };
  }
  return { recommend: 'screenshots', why: weak.length ? `only weak ${weak[0]} signals` : 'UI changed with no motion, timing, interaction, or flow signal' };
}

function git(repo, args) {
  const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${(res.stderr || res.error || '').toString().trim()}`);
  return res.stdout;
}

function gitDiff(dir, base) {
  const repo = git(dir, ['rev-parse', '--show-toplevel']).trim();
  let ref = base;
  if (!ref) {
    const head = spawnSync('git', ['rev-parse', '--abbrev-ref', 'origin/HEAD'], { cwd: repo, encoding: 'utf8' });
    ref = head.status === 0 ? head.stdout.trim() : '';
    if (!ref || ref === 'origin/HEAD') throw new Error('no origin/HEAD to compare with; pass --base <ref>');
  }
  const mergeBase = git(repo, ['merge-base', ref, 'HEAD']).trim();
  let diff = git(repo, ['diff', '--no-color', '--no-ext-diff', '--unified=0', mergeBase]);
  // Untracked files are new files the diff above cannot see; only UI files can carry a signal.
  for (const path of git(repo, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(isUiFile)) {
    let text;
    try {
      text = readFileSync(`${repo}/${path}`, 'utf8');
    } catch {
      continue;
    }
    const body = text.replace(/\r?\n$/, '').split(/\r?\n/);
    diff += `\ndiff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${body.length} @@\n`;
    diff += `${body.map((l) => `+${l}`).join('\n')}\n`;
  }
  return diff;
}

function parseArgs(argv) {
  const opts = { base: undefined, diffFile: undefined, repo: process.cwd() };
  const args = [...argv];
  const value = (flag) => {
    if (!args.length) throw new Error(`${flag} needs a value`);
    return args.shift();
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--base') opts.base = value(arg);
    else if (arg === '--diff-file') opts.diffFile = value(arg);
    else if (arg === '--repo') opts.repo = value(arg);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (opts.base && opts.diffFile) throw new Error('pass --base or --diff-file, not both');
  return opts;
}

function main() {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const diff = opts.diffFile
      ? readFileSync(opts.diffFile === '-' ? 0 : opts.diffFile, 'utf8')
      : gitDiff(opts.repo, opts.base);
    process.stdout.write(`${JSON.stringify(analyze(diff), null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`signals: ${err.message}\n`);
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
