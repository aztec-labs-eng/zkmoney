---
name: pr-visuals
description: This skill should be used when sf:pr reaches its visuals step, and when the user asks for "before and after screenshots", "a screen recording" of a change, "a before/after video or GIF", "record the flow", "show the animation in the PR", or "add visuals to the PR". Also runs as /sf:pr-visuals. Picks the medium from the change (a before/after screen recording when the UI moves, holds, reacts to input, or spans steps; annotated before/after screenshots for static UI; a diagram for architecture), captures it from the real app, and writes the description's Before / after section, which sf:pr puts in the PR. Publishes media only with --apply. Not for reviewing UI against the design system, which sf:ui-review does, or recordings unrelated to a PR.
argument-hint: "[PR | scope] [--recording | --screenshots | --diagram] [--apply]"
---

# PR visuals

Goal: a reviewer understands what the PR changed from the description alone,
trusts it enough to skip running the app, and approves quickly. Add a visual
only when it carries what the diff does not show at a glance.

Below, `<scripts>` means the absolute path of
`"${CLAUDE_PLUGIN_ROOT}/skills/pr-visuals/scripts"`: quote it in shell
commands, and write it resolved into a clip's or harness's `import`, where
no variable expands.
The scripts need Node 18+ and nothing else of their own; recording and
composing use the consuming project's Playwright, and video needs ffmpeg.
`references/recording.md` documents them.

Parse `$ARGUMENTS`: an optional PR number or URL (default: the current
branch's open PR, if any) or scope, an optional forced medium, and
`--apply`. Without `--apply`, produce the media and the section locally,
publish nothing, and leave the PR unchanged. With it, also publish the
media (section 5). This skill never commits, pushes the PR's branch, or
edits the PR; `sf:pr` does.

## 1. Choose the medium

Run `node <scripts>/signals.mjs` on the diff that ships. Once `sf:pr` has
committed it, pipe it in: `git diff $(git merge-base origin/<base> HEAD)
HEAD | node <scripts>/signals.mjs --diff-file -`; for a PR not checked out
here, `gh pr diff <PR> | node <scripts>/signals.mjs --diff-file -`
instead. On uncommitted work run directly, it
reads the working tree against the remote's default branch (`--base <ref>`
for another). It lists the changed UI files and the
motion, timing, interaction, and flow signals in their changed lines, and
recommends a medium. It reads only UI files, so `none` does not rule out a
diagram. Treat that as evidence: read the diff, the request, and any
reviewer's note that a still cannot show the change, then decide.

| The change | Medium |
| :--- | :--- |
| Moves: an animation, transition, shimmer, skeleton, or spinner added, changed, or removed | Before/after recording |
| Depends on time: a state that appears, holds, or clears (loading, pending, a hold that releases, a toast, live validation, polling) | Before/after recording |
| Reacts to input: hover, focus, drag, gestures, keyboard, what happens while typing | Before/after recording |
| Spans a flow: several steps or screens, navigation, a sheet or dialog opening, a submission and its result, where the order or the outcome is the point | Before/after recording |
| Static UI: layout, spacing, color, typography, copy, a new static component or state, responsive layout | Before/after screenshots, one pair per viewport that matters |
| Services, modules, or boundaries added, removed, or rewired | Architecture diagram (section 6) |
| A small tweak obvious from the diff, or logic with no rendered or structural change | No visual and no section |

A recording earns its place when a still would hide the point: when
something happens, in what order, or for how long. When a change has a
dynamic part and a static part, record the first and screenshot the second.
A medium forced by the arguments or the request wins; say so when it
disagrees with the evidence.

Plan before capturing: one clip per behavior, each 5 to 15 seconds, at most
four, most important first. For each, note the start state, the steps, the
named moments (marks), and what the reviewer should notice on each side.
For a bug fix, Before follows the bug's reproduction (from `sf:pr`, or the
triage handoff when run directly) with an `issue` highlight on the bug;
After runs the same steps and shows the fix. Note the
affected flows you will not record and why.

## 2. Before and after builds

- **After** is the local checkout when the PR's branch is checked out here
  (the commit `sf:pr` made, or the working change when the user runs this
  skill directly), else the PR's head.
- **Before** is what ships today: the merge base with the base branch, or,
  if the branch has merged the base branch since, the head with the PR's
  own commits reverted, so both sides share every upstream change.
- Build and serve both at once (separate worktrees or output directories;
  After from a worktree of HEAD once `sf:pr` has committed, so files it left
  out stay out), with the same build settings, backend, and data. Start the stack with the
  project's instructions or run skill (`/run` in Claude Code), and give each
  server every backend address the flow needs.
- Before capturing, prove each server runs the code it claims: find a
  string, class, or label the change adds in the served After bundle, and
  its absence from Before. A failed build serving stale files looks the same
  as a good one.
- Stage the same preconditions on both sides, the same way: account state,
  cached data, feature flags, viewport.

Bring the full local stack up when the flow needs it, however long that
takes; a recording from a mock or a half-working stack is not evidence. If
the app cannot run, say what could not be captured rather than publishing
something else.

## 3. Capture

**Recordings** follow `references/recording.md`. A clip script drives each
side through identical steps with the project's Playwright and records with
`<scripts>/recorder.mjs`: frames, named marks, the boxes of the elements to
highlight, and taps. A harness runs expensive setup, such as sign-up, once
per build, so clips can be retaken without it. When the state to see lasts
under about a second and a half, stretch it by delaying the requests that
end it, say so in the description, and add a real-speed clip in a collapsed
section.

**Screenshots** use the same recorder (start, `snapshot`, stop) so the same
overlays apply, and `compose.mjs --still <mark>` renders the annotated pair.
Capture both sides at the same viewport and state, one recording per
viewport. Screenshots already taken in this session, such as those
`sf:ui-review` returned, show which states and viewports matter, but capture
the PR's pair with the recorder so the overlays apply and both sides show
the commits named.

## 4. Overlays and composition

Write a compose spec per clip and run `node <scripts>/compose.mjs <spec>`.
It puts the sides next to each other (stacked for landscape viewports),
labeled Before and After with the commit each shows, with a timer per side
and the captions, highlights, and tap rings, lined up on the compared moment
(`align`), and writes an MP4 and a looping GIF.

Overlays say at a glance where to look, without hiding the UI:

- **Before** marks what is wrong or going away: `issue` or `removed`.
- **After** marks what is fixed or new: `fixed`, `added`, or `changed`.
  `note` points at something unchanged that explains the rest.
- At most two highlights per side at a time, each labeled in six words or
  fewer, shown from when the state appears until it stops mattering. Track
  the element rather than fixing a box, so the outline follows it.
- One caption per key moment, under the frame, in plain words and specific
  about values ("$7 accepted against the stale $75.00").
- If the key moment passes in under two seconds, pause on it (`pauses`).
  Pauses and slow segments are badged, and pauses stop the timers.

Check before publishing: render `--still` at each mark that matters and look
at it. Fix a highlight that misses its element, a caption at the wrong
moment, or a side showing the wrong build, then compose again.

## 5. Publish and write the section

Publish only with `--apply`:

- **GitHub or GitLab**: `node <scripts>/publish.mjs --branch
  <pr-branch>-pr-assets --dir <folder> --push <files>` commits the media to
  a separate assets branch without touching the working tree, and prints
  commit-pinned URLs and Markdown: each GIF inline, linking to its MP4.
  Keep the assets branch after the merge, since the description loads from
  it. In a private repository the media shows only to signed-in members.
  Follow the project's own convention for PR media if it has one.
- **Otherwise**, or when pushing a branch is not allowed: list the local
  files under the heading, to be attached by hand. PR and MR creation
  cannot attach files, and a local path renders broken.

Unless section 1 chose no visual, write a `### Before / after` section, with
or without `--apply`, for `sf:pr` to place after the list of changes. In
it:

1. One short paragraph on how it was captured: the stack, what Before and
   After are with their commits, the precondition staged, and anything
   added to make it watchable (a request delay, pauses).
2. Per clip: a bold name, one or two sentences on what Before shows and
   what After shows, then the GIF linking to its MP4, with alt text that
   describes both sides. A screenshot pair is the same with its PNG, one
   per viewport; a diagram is its Mermaid block, with nothing to publish.
3. Any real-speed clip in a collapsed `<details>` section.
4. One line naming flows not recorded and why.

Return the section. When section 1 chose no visual but the PR already has
one, say so, and `sf:pr` removes it. When the user runs this skill
directly, also say that `/sf:pr` puts the section in the description.

## 6. Architecture diagrams

Use a text diagram that renders in the PR host (GitHub and GitLab render
Mermaid fenced blocks), so it stays in the description and needs no media.
Show only the parts the change touches and their immediate neighbors. Mark
added, removed, and changed nodes distinctly, label edges with what flows
across them when that changed, and add a one-line legend. Keep it to one
diagram unless the before and after differ too much; then show two small
ones.

```mermaid
flowchart LR
  classDef added fill:#d2f5d2,stroke:#2e7d32
  classDef removed fill:#f8d7da,stroke:#b71c1c,stroke-dasharray: 4 2
  classDef changed fill:#fff3cd,stroke:#b26a00
  api[API] --> svc[Order service]:::changed
  svc --> q[Outbox queue]:::added
  svc -.-> legacy[Sync mailer]:::removed
```

Legend: green added, red dashed removed, amber changed.

## 7. Keep the visuals current

The visuals always show the PR's current head. When a change would alter
what a recording or screenshot shows, whatever caused it (a follow-up
request, a review fix, a merge from the base branch or a conflict
resolution), redo the affected captures before the change reaches the PR:

1. Capture After as section 2 defines it.
2. Re-record the affected After clips, reusing any clip this session already
   took of the same code (the same commit, or the working change `sf:pr`
   then committed unedited) and composing it again to name the new commit.
   Bring the stack back up if it is down, however long that takes.
   Re-record Before too when the base changed the same screens. Never ask
   whether to re-record a visual change.
3. Compose and check the new media.
4. Once every affected capture is redone, publish (with `--apply`) and
   return the section as section 5 says, naming the new commit. If a
   capture cannot be redone, publish nothing, return no new section, and
   say which clips in the current section are out of date, what could not
   be captured, and why.

Never return a section whose visuals show something the head has changed.
Visuals of screens a change leaves as they were stay current, captured at
the commit the section names.

When done, stop the servers, harnesses, and browsers started for capture,
unless more takes are likely in this session.
