#!/usr/bin/env node
// run-clip: submits a clip module to a harness running serveClips() (recorder.mjs), waits for it to
// finish, and prints its result.
//
// Usage: node run-clip.mjs <queue-dir> <clip.mjs> [--timeout <seconds>]
//
// Waits up to the timeout (default 540 s, under a 10-minute shell tool limit) for a live harness,
// then for the clip. A clip still queued when run-clip times out or is interrupted is cancelled.
// Exit codes: 0 the clip returned, 1 it threw, timed out, or the harness stopped, 2 bad usage.

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { HEARTBEAT_MS } from './recorder.mjs';

const fail = (msg, code = 1) => {
  process.stderr.write(`run-clip: ${msg}\n`);
  process.exit(code);
};

// serveClips touches <queue>/ready every HEARTBEAT_MS; a harness that has not for this long is gone.
const STALE_MS = 5 * HEARTBEAT_MS;

/** The serving harness's identity (its ready line), or null when none is serving the queue. */
function harness(queue) {
  const ready = join(queue, 'ready');
  try {
    if (Date.now() - statSync(ready).mtimeMs > STALE_MS) return null;
    return readFileSync(ready, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

async function main() {
  const args = process.argv.slice(2);
  let timeout = 540;
  const t = args.indexOf('--timeout');
  if (t !== -1) {
    timeout = Number(args[t + 1]);
    args.splice(t, 2);
  }
  if (args.length !== 2 || !(timeout > 0)) fail('usage: run-clip.mjs <queue-dir> <clip.mjs> [--timeout <seconds>]', 2);
  const queue = resolve(args[0]);
  const clip = resolve(args[1]);
  if (!existsSync(clip)) fail(`no such clip: ${clip}`, 2);
  const deadline = Date.now() + timeout * 1000;

  let id;
  while (!(id = harness(queue)) || existsSync(join(queue, 'quit'))) {
    if (Date.now() > deadline) fail(`no harness is serving ${queue}`);
    await sleep(250);
  }
  let n = 1;
  for (;;) {
    try {
      writeFileSync(join(queue, `${n}.request`), `${clip}\n`, { flag: 'wx' });
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      n++;
    }
  }
  const out = join(queue, `${n}.json`);
  const cancel = (code) => {
    if (!existsSync(out)) writeFileSync(join(queue, `${n}.cancel`), '');
    process.exit(code);
  };
  process.on('SIGINT', () => cancel(130));
  process.on('SIGTERM', () => cancel(143));
  while (!existsSync(out)) {
    if (harness(queue) !== id && !existsSync(out)) {
      fail(`the harness serving ${queue} stopped before clip ${n} finished`);
    }
    if (Date.now() > deadline) {
      writeFileSync(join(queue, `${n}.cancel`), '');
      fail(`clip ${n} did not finish within ${timeout} s: cancelled if it had not started, else it runs on and writes ${out}`);
    }
    await sleep(250);
  }
  const text = readFileSync(out, 'utf8');
  process.stdout.write(text);
  process.exit(JSON.parse(text).ok ? 0 : 1);
}

main();
