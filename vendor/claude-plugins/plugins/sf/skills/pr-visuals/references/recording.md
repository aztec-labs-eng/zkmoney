# Recording before/after clips

The tools in `../scripts/`, run with Node 18+:

| Script | Does |
| :--- | :--- |
| `signals.mjs` | Reads the diff and reports the evidence for recording, screenshots, or no UI visual |
| `recorder.mjs` | Library a clip imports: records a Playwright page as frames plus marks, element tracks, and taps; runs a clip harness; finds the project's Playwright |
| `run-clip.mjs` | Hands a clip to a running harness and prints its result |
| `compose.mjs` | Turns the recordings and a spec into a side-by-side MP4 and GIF, or an annotated PNG |
| `publish.mjs` | Commits the media to an assets branch and prints commit-pinned Markdown |

## What it needs

- **Playwright** from the consuming project. The scripts look for
  `playwright`, `@playwright/test`, or `playwright-core` from the directory
  given by `--playwright` or `SF_PLAYWRIGHT_FROM` (default: the working
  directory); in a monorepo, point it at the package that depends on
  Playwright. A project without it: install it into a scratch directory
  outside the project (`npm install --prefix <scratch> playwright`, then
  `npx --prefix <scratch> playwright install chromium`) and point there.
  Never add it to the project's manifests for a recording.
- **ffmpeg** for video: `--ffmpeg`, `FFMPEG`, or `ffmpeg` on `PATH` (`brew`,
  `apt`, or `dnf install ffmpeg`). `pip install imageio-ffmpeg` puts nothing
  on `PATH`, so pass its binary:

  ```bash
  --ffmpeg "$(python3 -c 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())')"
  ```

  Without an H.264 encoder only the GIF is written. Stills need no ffmpeg.
- **A scratch directory** for clips, frames, and output that is never
  committed: the workspace's `.context/` when there is one, else a directory
  inside the project listed in `$(git rev-parse --git-path info/exclude)`,
  which also works in a linked worktree (never edit `.gitignore` for it).
  Clips and the harness live there so their imports resolve from the
  project.

## The harness

Setup that takes minutes, such as signing up or seeding an account, runs
once per build. The harness opens one browser context per side, does the
setup, then serves clips until told to stop:

```js
// <scratch>/harness.mjs — run with: node <scratch>/harness.mjs
import { createRecorder, launchChromium, loadPlaywright, serveClips } from '<scripts>/recorder.mjs';

const playwright = loadPlaywright('<package that depends on Playwright>');
const browser = await launchChromium(playwright);
const origins = { before: 'http://localhost:5541', after: 'http://localhost:5542' };
const pages = {};
for (const [side, baseURL] of Object.entries(origins)) {
  const context = await browser.newContext({ baseURL, viewport: { width: 402, height: 874 }, deviceScaleFactor: 2 });
  pages[side] = await context.newPage();
  await signUp(pages[side]); // the project's own setup, identical on both sides
}
await serveClips({
  queue: '<scratch>/queue',
  context: { pages, record: (side, name) => createRecorder(pages[side], { dir: `<scratch>/frames/${name}-${side}` }) },
  log: console.log,
});
await browser.close();
```

Run it in the background. When the setup needs the project's TypeScript test
helpers (its sign-up, its virtual authenticator), write the harness as a
test in the project's Playwright runner instead: one test, with a timeout of
hours, that does the setup with the project's helpers and then awaits
`serveClips`. Stop the harness by creating `<scratch>/queue/quit`.

## A clip

A clip is an ES module whose default export receives the harness's context.
Drive both sides through the same steps, wait on UI state rather than fixed
sleeps, and mark each moment the spec will refer to:

```js
// <scratch>/clips/paylink.mjs
export default async ({ pages, record }) => {
  const out = {};
  for (const side of ['before', 'after']) {
    const page = pages[side];
    await stageStaleBalance(page); // the same precondition, the same way, on both sides
    const rec = record(side, 'paylink');
    await rec.start();
    await page.goto('/links/new');
    const amount = page.getByLabel('Amount', { exact: true });
    await amount.waitFor();
    await rec.track('cta', page.getByRole('button', { name: /^(Next|Checking balance…)$/ }));
    await rec.track('available', page.locator('.available-figure'));
    rec.mark('form');
    await amount.pressSequentially('7', { delay: 150 });
    rec.mark('typed');
    await page.getByText('Balance not enough').waitFor();
    rec.mark('live');
    await page.waitForTimeout(2500); // let the end state sit before the clip ends
    out[side] = await rec.stop();
  }
  return out;
};
```

Run it with
`node <scripts>/run-clip.mjs <scratch>/queue <scratch>/clips/paylink.mjs`,
with the shell tool's own timeout raised above run-clip's 540 s (Claude
Code's shell allows 10 minutes but defaults to 2), so a stuck clip fails
instead of the tool killing run-clip mid-clip. It prints each side's frame count, length, and mark times;
check that both sides reached every mark and that the timings make sense
before composing. When a clip fails, read the error it prints and the
harness's log.

run-clip waits up to `--timeout` seconds (default 540) for a live harness
and the clip, cancels a clip still queued at the timeout, and fails at once
if the harness stops. End every recording with `rec.stop()`: when a clip
ends, the harness aborts any recorder still running, and an aborted
recording has no `index.json`. An edited clip is re-imported on each run;
modules it imports stay cached until the harness restarts.

The recorder and the harness empty their directory when they start, so give
each its own scratch directory. They empty only a new or empty directory or
one they made (it holds a `.sf-pr-visuals` marker), and never one that holds
the working directory.

Recorder API (`createRecorder(page, { dir, quality, trackInterval })`):

| Call | Does |
| :--- | :--- |
| `await rec.start()` | Clears `dir`, starts recording (DevTools screencast in Chromium, timed screenshots elsewhere), saves a screenshot, and marks `start` |
| `rec.mark(label)` | Names this moment while recording; the first mark with a label wins |
| `await rec.snapshot(label)` | Saves a screenshot and marks it, so a still at the mark shows this state even when the screencast sends no frame |
| `await rec.track(name, locator)` | Follows an element's box while recording, for highlights; also takes an async function returning a box or null |
| `rec.untrack(name)` | Stops following it |
| `await rec.click(locator, options)` | Waits until the element can be clicked, then clicks it and records a tap ring when and where the click lands |
| `rec.tap(x, y)` | Records a tap ring without clicking |
| `await rec.stop()` | Saves a screenshot, marks `stop`, writes `index.json`, and returns frames, seconds, and mark times |
| `await rec.abort()` | Stops without writing `index.json` |

### Timing and preconditions

- Let a transition settle before a mark you will pause, caption, or
  highlight on: wait for the element to stop moving, or for the animation's
  length, so the frame shows the finished state.

- A state shorter than about a second and a half is hard to see. Delay the
  requests that end it, for example
  `page.route('<node or API url>/**', async (r) => { await new Promise((s) => setTimeout(s, 250)); await r.continue(); })`,
  pick a delay close to a real remote backend's, and say so in the
  description. Also record it at real speed for a collapsed section.
- Stage preconditions through the app's own storage, test hooks, or API,
  never by editing the app's code for a recording.
- Use the viewports the design guidelines name; otherwise a phone at
  402×874 and device scale 2, and a desktop clip only when the layout
  differs there.

## The compose spec

JSON; paths are relative to the spec file. A mark reference is a mark label
on that side, or a number of seconds after the side's `start`.

| Key | Meaning | Default |
| :--- | :--- | :--- |
| `title` | One line above both sides | none |
| `sides.before`, `sides.after` | `{ dir, label, note, viewport }`: the recording, its heading, a note such as `main @ 1a2b3c4` or `this PR @ 5d6e7f8`, and the CSS viewport when `index.json` has none. Either side alone gives a one-sided clip | label `Before` / `After` |
| `align`, `lead` | Start each side `lead` seconds before its own `align` mark, so the sides line up on it | `start`, `1` |
| `hold` | Seconds the final frame holds before the GIF loops | `1.5` |
| `timer` | `{ from, label }` per side, for example `{ "label": "s since reload" }`; `false` hides it | `{ "from": "start", "label": "s" }` |
| `captions` | `[{ side, at, until, text }]`; the latest caption that has started shows under its side | none |
| `highlights` | `[{ side, track or box, at, until, kind, label }]`; `kind` is `issue`, `removed`, `fixed`, `added`, `changed`, or `note`; `box` is `{ x, y, width, height }` in CSS pixels | none |
| `pauses` | `[{ at, seconds, side }]`: freeze both sides at a moment, badged, timers stopped | none |
| `slow` | `[{ from, until, rate, side }]`: play a stretch at `rate` (0.05 to 1), badged | none |
| `taps` | Draw tap rings | `true` |
| `width`, `layout` | Side width in pixels; `row`, `column`, or `auto` (stacked for landscape) | up to 420 portrait, 800 landscape; `auto` |
| `fps`, `gifWidth` | Frame rate, and a narrower GIF | `12`, full width |

Required: `side` and `text` in a caption; `side`, `kind`, and `track` or
`box` in a highlight; `at` and `seconds` in a pause; `from`, `until`, and
`rate` in a slow segment. `at` defaults to `start`, and `until` to the end.
Pauses and slow segments use the after side's marks unless they name a side.
Highlight colors: red for `issue` (solid) and `removed` (dashed), green for
`fixed` and `added`, amber for `changed`, blue for `note`.

For the clip above:

```json
{
  "title": "Paylink amount: the balance check runs as you type",
  "sides": {
    "before": { "dir": "frames/paylink-before", "note": "main @ 1a2b3c4" },
    "after": { "dir": "frames/paylink-after", "note": "this PR @ 5d6e7f8" }
  },
  "align": "typed",
  "captions": [
    { "side": "before", "at": "typed", "text": "$7 accepted against the stale $75.00" },
    { "side": "after", "at": "live", "text": "Checked against the live balance" }
  ],
  "highlights": [
    { "side": "before", "track": "available", "at": "form", "kind": "issue", "label": "Stale balance" },
    { "side": "after", "track": "cta", "at": "live", "kind": "fixed", "label": "Blocked until enough" }
  ],
  "pauses": [{ "at": "live", "seconds": 1.5 }]
}
```

```bash
node <scripts>/compose.mjs <scratch>/paylink.json --check          # validate, print the timeline
node <scripts>/compose.mjs <scratch>/paylink.json --still typed    # paylink.png at that mark
node <scripts>/compose.mjs <scratch>/paylink.json                  # paylink.mp4 and paylink.gif
```

It prints a report with the output sizes and any warnings. Keep a GIF under
5 MB where possible and always under GitHub's 10 MB image limit: lower `fps`
to 8 or 10, set `gifWidth`, or trim with `align`, `lead`, and the `stop`
mark.

## Publishing

```bash
node <scripts>/publish.mjs --branch <pr-branch>-pr-assets --dir recordings --push \
  <scratch>/paylink.gif <scratch>/paylink.mp4
```

The commit's parent is the branch's current tip, so links in earlier
descriptions keep working. Without `--push` it only creates the commit
locally. It refuses the checked-out branch, the default branch, and any
branch holding files that are not media. The Markdown it prints is a
starting point: replace the alt text with what each side shows.
