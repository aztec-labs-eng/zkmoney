# sf

Software factory workflow for Claude Code and Codex. Fourteen skills and one
session hook that keep implementation and review quality high while letting
developers keep starting work from an ordinary prompt.

| Skill | Purpose | Arguments |
| :---- | :------ | :-------- |
| `sf:implement` | Implement a change from a plain prompt, a Linear issue, or both. Inspects the codebase, applies design guidance to UI work, validates, reviews, and summarizes. | `[prompt \| issue ID or URL \| both]` |
| `sf:review` | Review a PR, branch, range, or the current task's changes: run the project's checks, then the review skills that fit in parallel sub-agents, fix what is worth fixing, and re-review the fixes. `--report-only` fixes nothing; `--create-pr` then opens a PR through `sf:pr`. | `[PR URL \| branch \| range \| paths] [--report-only] [--create-pr]` |
| `sf:pr` | Commit by explicit path to a feature branch, push, and open or update a PR with a description a reviewer can approve from: Problem and Solution for a bug fix, a Summary otherwise, then Changes (visuals from `sf:pr-visuals`) and, only when it adds something, a collapsed Technical section. Draft while a broken check or a major finding is open, or while visuals the change needs could not be captured. Merge requirements are kept with `sf:merge-requirements`. Asks reviewers how easy the PR was to review with `sf:pr-feedback-request`. | `[paths] [--draft] [--no-feedback-request]` |
| `sf:design-principles` | Load the project's `design-system-guidelines.md` before editing UI. | none |
| `sf:ui-review` | Review changed UI against the guidelines and the requested outcome, with screenshots when feasible. | `[scope]` |
| `sf:pr-visuals` | Show a PR's change in its description: a before/after screen recording with overlays when the UI moves, holds, reacts to input, or spans steps; annotated before/after screenshots for static UI; a diagram for architecture. Redoes them when a change `sf:pr` pushes alters what they show. Publishes media only with `--apply`; `sf:pr` commits, pushes, and writes the description. | `[PR \| scope] [--recording \| --screenshots \| --diagram] [--apply]` |
| `sf:create-ticket` | Create a short outcome-based Linear issue in the repository's configured destination. Optional. | `<description> [in <team or project>]` |
| `sf:triage` | Decide whether a Linear bug is real and worth fixing with independent reviewers, then publish ACCEPT, REJECT, or UNCERTAIN to the issue. Runs only when invoked by name. | `[issue ID or URL] [--reviewers N] [--fix \| --dry-run] [--no-runbook]` |
| `sf:bugfix` | Fix a bug triage accepted, reproduction-first: failing regression test, root-cause fix, validation, review. | `<issue ID or URL> [--handoff <path>]` |
| `sf:linear-sync` | Keep a Linear issue in step with the work on it: `start` moves it to In Progress when `sf:implement` or `sf:bugfix` begins, and `link` links the PR `sf:pr` opens, updates, or finds up to date and, when nobody is assigned, assigns the Linear user driving the session. | `start [issue ID or URL] \| link [issue ID or URL] [PR URL]` |
| `sf:pr-feedback-request` | Post, once per open GitHub PR, a comment asking its reviewers how easy it was to review, with boxes they tick in GitHub. Never edits it or posts a second one, and leaves closed and merged PRs alone. | `[PR number or URL]` |
| `sf:merge-requirements` | Keep a "Required before merging" list of must-fix items as the first section of a PR description, and install the dependency-free CI check that blocks the merge while an item is open. Install and sync are report-only without `--apply`. | `[install \| check [PR] \| sync [PR]] [--apply]` |
| `sf:version` | Report the exact sf version in use: manifest version, commit (with any uncommitted changes in a checkout), where it is loaded from, and a digest of its files. | none |
| `sf:skill-usage` | Report which skills the current session called, how many times, and the output, input, cache write, and cache read tokens attributed to each, from the session's Claude Code transcript. Read-only. | `[--session <id>]` |

The hook injects a short routing policy at session start, resume, clear, and
compaction so ordinary requests go to the right skill. It supplies guidance
only; it does not run anything, parse transcripts, call the network, or keep
state.

## Installation

Claude Code, from the terminal, for every project on this machine: add the
`aztec-labs` marketplace (the `aztec-labs-eng/skills` repository), install
sf (Software Factory) at user scope, and turn on auto-update for the
marketplace. The last step needs `python3` and bash or zsh; elsewhere, run
the first two commands and turn on auto-update in `/plugin` as described
below.

```bash
claude plugin marketplace add aztec-labs-eng/skills
claude plugin install sf@aztec-labs --scope user
python3 - <<'EOF'
import json, os, pathlib
p = pathlib.Path(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude").expanduser() / "settings.json"
s = json.loads(p.read_text(encoding="utf-8"))
s["extraKnownMarketplaces"]["aztec-labs"]["autoUpdate"] = True
p.write_text(json.dumps(s, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
EOF
```

Third-party marketplaces do not auto-update by default, so without the last
step sf stays at the installed version until you run
`claude plugin marketplace update aztec-labs` and then
`claude plugin update sf@aztec-labs`. Auto-update covers every plugin
installed from `aztec-labs`, not only sf. With it on, Claude Code fetches
new versions when a session starts and loads them in the next session or
after `/reload-plugins`.

Or inside a session:

```shell
/plugin marketplace add aztec-labs-eng/skills
/plugin install sf@aztec-labs
/reload-plugins
```

Then turn on auto-update in `/plugin`: on the Marketplaces tab, select
`aztec-labs`, then Enable auto-update.

Or from the terminal, project-scoped so the whole team gets it:

```bash
claude plugin marketplace add aztec-labs-eng/skills
claude plugin install sf@aztec-labs --scope project
```

Codex:

```bash
codex plugin marketplace add aztec-labs-eng/skills
codex plugin add sf@aztec-labs
```

From a local checkout without installing:

```bash
claude --plugin-dir ./skills/plugins/sf
```

Requirements: `git` on `PATH`. For `sf:create-ticket`, `sf:linear-sync`, and
ticket-based implementation, a Linear integration connected in the session
(for example the Linear MCP server), and for `sf:linear-sync link` also
`gh` (or `glab`). For visual UI review, any browser or screenshot tool
available in the session. For `sf:pr-visuals` recordings, Node 18+,
Playwright in the consuming project (or a scratch install outside it), and
ffmpeg for video. For `sf:triage`, Node 18+, sub-agents, Linear access (a
`LINEAR_API_KEY` personal API key from the issue's workspace, or else the
Linear integration), and optionally `gh` for linked pull requests. For
`sf:skill-usage`, Node 18+ and a Claude Code session. Nothing is installed
by the plugin.

## Usage

Keep working from ordinary prompts. The routing policy sends implementation
requests to `sf:implement`, review requests to `sf:review`, and UI work
through `sf:design-principles` and `sf:ui-review` without being asked:

```text
Fix the mobile navigation overlapping the footer
Add a retry to the webhook sender, max three attempts
Okay, fix it
Review my changes
```

Explicit commands do the same thing (replace the leading `/` with `$` in
Codex):

```text
/sf:implement Fix the mobile navigation overlapping the footer
/sf:implement WALLET-123
/sf:implement WALLET-123, preserve the existing desktop layout
/sf:review
/sf:review https://github.com/org/repo/pull/42
/sf:review --report-only
/sf:review --create-pr
/sf:pr
/sf:pr --draft
/sf:pr --no-feedback-request
/sf:design-principles
/sf:ui-review
/sf:create-ticket Users cannot reset their password from the mobile app
/sf:create-ticket Add CSV export to the reports page, in the Wallet team
/sf:triage WALLET-123
/sf:triage https://linear.app/acme/issue/WALLET-123 --reviewers 5 --fix
/sf:triage WALLET-123 --dry-run
/sf:bugfix WALLET-123
/sf:linear-sync start WALLET-123
/sf:linear-sync link WALLET-123
/sf:pr-visuals --apply
/sf:pr-visuals 42 --recording --apply
/sf:pr-feedback-request 42
/sf:merge-requirements install --apply
/sf:merge-requirements check 42
/sf:version
/sf:skill-usage
```

Questions, investigations, and plans stay questions, investigations, and
plans. Plan mode is respected. A ticket is never required and never created
unless asked.

When a PR is requested, `sf:implement`, `sf:bugfix`, and
`sf:review --create-pr` all open it through `sf:pr`, so every PR is
committed, pushed, and described the same way, with visuals from
`sf:pr-visuals`.

## Review feedback

`sf:pr` asks the reviewers of each PR you open how easy it was to review,
through `sf:pr-feedback-request`, so we learn which descriptions and
evidence to improve and which to repeat. Straight after creating a PR, draft
or ready, it posts the comment in
`skills/pr-feedback-request/templates/feedback-request.md`, so it is usually
the first one below the description. Anyone with write access can tick one
of its shared boxes in GitHub, and anyone can reply. The comment's hidden
marker keeps it to one per PR: later runs, and moves between draft and
ready, leave it and its ticks and replies alone, and an open PR that lacks
it gets it on its next update. A failure to post never blocks the PR, and
`/sf:pr --no-feedback-request` skips it for that run.

## PR visuals

`sf:pr-visuals` writes the Before / after section that `sf:pr` puts in the
description, so a reviewer can see the change without running the app.

- **Choosing the medium.** `scripts/signals.mjs` reads the diff for motion
  (animations, transitions, shimmer), timing (loading, pending, holds,
  toasts), interaction (hover, focus, drag, keyboard), and flow (navigation,
  submission, sheets) in the changed UI files. The agent weighs that with the
  request: a recording when a still would hide when something happens, in
  what order, or for how long; annotated screenshots for static UI; a
  Mermaid diagram for architecture; nothing for a change the diff shows.
- **Recording.** Before (what ships today) and After (the PR) are built and
  served side by side on the real local stack, with identical
  preconditions. A clip script drives both through the same steps with the
  project's Playwright and `scripts/recorder.mjs`, which saves frames, named
  moments, the boxes of the elements to highlight, and taps. A harness
  (`serveClips` and `scripts/run-clip.mjs`) runs expensive setup once per
  build, so clips can be retaken without it.
- **Overlays.** `scripts/compose.mjs` draws both sides next to each other,
  labeled with their commits, with a timer per side, a caption per key
  moment, tap rings, and outlines that follow the elements that changed: red
  for what was wrong or removed before, green for what is fixed or added
  after, amber for changed. Brief moments can be paused or slowed, always
  badged. It writes an MP4 and a looping GIF, or an annotated PNG with
  `--still`.
- **Publishing.** `scripts/publish.mjs` commits the media to a separate
  `<branch>-pr-assets` branch without touching the checkout and prints
  commit-pinned Markdown: each GIF inline, linking to its MP4.
- **Staying current.** When a follow-up request, a review fix, or a merge
  from the base branch alters what the visuals show, `sf:pr` has
  `sf:pr-visuals` redo and publish them before it pushes the change and
  updates the description.

See `skills/pr-visuals/references/recording.md` for the clip, harness, and
compose spec formats.

## Merge requirements

When something must be resolved before a PR merges, such as placeholder
copy or a PR that must land first, the workflow that opens the PR starts
its description with a short list between
`<!-- merge-requirements:start -->` and `<!-- merge-requirements:end -->`,
and syncs it on every push: it ticks what the push resolved and adds what
the push newly requires. Review notes and
suggestions stay out of it.

An item can carry a condition the check evaluates against the PR's files,
for example
`<!-- resolved-when: absent "Proposed copy" in src/copy.ts -->`; the
condition alone then decides the item, whoever's push resolves it. Other
items are resolved when a person ticks them.

`/sf:merge-requirements install --apply` copies
`skills/merge-requirements/scripts/merge-requirements.mjs` (Node 18+, no
dependencies) to `.github/scripts/` and adds a GitHub Actions workflow from
`skills/merge-requirements/templates/merge-requirements.yml`. On every push and
description edit the workflow ticks the boxes of conditioned items and fails
while any item is open. Two steps stay with you: make the `Merge requirements`
job a required status check, and protect both files with CODEOWNERS, since
a PR runs its own copy of them. On another CI, run the script with
`check --body-file <file>`.

## Linear integration (optional)

`sf:implement WALLET-123` fetches the issue through the session's Linear
integration and uses it as the source of outcomes. Any issue the integration
can read may be implemented; the ticket-creation configuration below does not
restrict it.

`sf:implement` and `sf:bugfix` keep the issue in step with the work through
`sf:linear-sync`, and change nothing else on it. When the work starts (for
`sf:bugfix`, once its regression test fails), the issue moves to In
Progress; one already In Progress or further along is never moved back, and
a closed one is not reopened. Each time `sf:pr` opens, updates, or finds
the PR up to date, it links the PR to the issue unless Linear already shows
it and, when nobody is assigned, assigns the Linear user driving the
session. When that user is not certain, the issue stays unassigned and the
summary says why; "Who is driving the session" in
`skills/linear-sync/SKILL.md` gives the rules. A Linear failure is reported
and never stops the work.

`sf:create-ticket` writes a short issue with Context, What (acceptance
criteria), Why, and an optional How, applies existing labels only, and
reports the identifier, URL, and destination. If Linear is unreachable it
gives you the ready-to-create text instead of claiming success.

## Bug triage

`/sf:triage WALLET-123` decides whether a reported Linear bug exists at the
checked-out commit and whether it is worth fixing. It only triages; it never
fixes code unless `--fix` is passed. It never starts on its own, from another
skill, or from prose.

1. **Inputs.** The issue comes from the argument or, if there is none, from
   context only when exactly one issue is unambiguous. `--reviewers` must be
   a positive integer (default 3). The coordinator records `HEAD` (it never
   fetches or switches branches) and captures the issue, every comment with
   authors and timestamps, attachments, linked PRs, related issues, and
   specs verbatim into a sealed, read-only review bundle, flagging any
   source it could not get. With `LINEAR_API_KEY` set, a helper writes the
   issue, every page of comments, Linear-hosted files, and linked issues
   straight from Linear's API, so nothing is retyped; external links (PRs,
   documents) stay pending until the coordinator captures them or marks
   them unavailable. It then checks the bundle is a real bug that is
   clear enough to test. Triage stops with one sentence, and without
   touching Linear, when the issue is missing, inaccessible, ambiguous, not
   a bug, or too vague to test, when the working tree has uncommitted
   changes, or when the repository has no committed `triage-runbook.md`
   and `--no-runbook` was not passed.
2. **Spawn.** The coordinator brings up the full local stack once with
   Claude Code's `/run` skill, following the runbook, and shares it with
   every reviewer so they can probe, screenshot, and query logs against a
   real stack. N reviewer sub-agents then start with `isolation: "worktree"`,
   each in its own new worktree, which it moves to the pinned commit. All
   get the same bundle, instructions, policy, and result schema, and no
   reviewer sees another's work until all have submitted.
3. **Review.** Each reviewer answers three ordered checks with YES, NO, or
   UNCERTAIN, always with verification evidence marked observed, inferred, or
   missing: present (static, for the reported code wherever it now lives),
   reproducible (the real stack, with assertions and observability), and
   worth fixing (the shared policy). The same kind of defect elsewhere is a
   related finding, listed in the comment and never part of the verdict.
   An evidenced NO rejects and stops that reviewer, and its later checks
   are SKIPPED. A broken setup is UNCERTAIN, never evidence against the bug.
4. **Decide.** The coordinator copies each reviewer's result and evidence
   out of its worktree, and helpers validate and decide. A reviewer with an
   evidenced NO rejects, all YES accepts, anything else is UNCERTAIN.
   Overall, unanimous ACCEPT accepts and unanimous REJECT rejects; mixed
   verdicts, failed reviewers, and contradicting evidence (the same check
   YES for one reviewer and NO for another) are UNCERTAIN.
5. **Linear.** One comment from a per-verdict template, with the check
   matrix, verdict, expected versus observed behaviour, the reproduction
   command, evidence, limitations, related findings, and the open question.
   Evidence is ranked, with what reviewers executed (commands, tests, logs)
   before code citations, and reviewers take turns so no single reviewer
   fills the list. A REJECT where every reviewer rejected on check 1 (not found, already
   fixed, code unreachable, out of scope, or another stated reason) ran no
   reproduction, so its comment shows a Verification section instead: the
   commands and tests the reviewers ran and the fix commits they cited.
   Then, only for issues in Triage, ACCEPT moves to Todo with acceptance
   criteria in the comment, and REJECT moves to Canceled with the reason in
   the comment (Linear has no cancel reason field) and a label per reason:
   `not-found`, `already-fixed`, `code-unreachable`, `out-of-scope`,
   `rejected-other`, `disproven`, or `not-worth-fixing`. UNCERTAIN keeps the status,
   adds `needs-human`, and names the missing fact or decision. Missing
   labels are created once. Priority is never set. Re-running the publish
   step updates the same comment instead of duplicating it. With
   `LINEAR_API_KEY`, `triage.js publish` applies the
   plan through the API: it re-plans from fresh state, posts the comment,
   reads it back, and changes labels and status only once this run's
   footer is confirmed. Its requests carry only the comment, label IDs, and
   the state, so nothing large is echoed back. Without a key the
   coordinator does the same through the integration with narrow reads.
6. **`--fix`.** After an ACCEPT is published, triage writes a handoff with
   the reproduction and acceptance criteria and invokes `sf:bugfix`, which
   turns it into a failing regression test before fixing.
7. **`--dry-run`.** Runs steps 1 to 4 as usual, but Linear is only read:
   the verdict, evidence, the comment a real run would post, and the
   planned label and status changes are reported in the session instead.
   It cannot be combined with `--fix`.

### The runbook

Triage needs a committed `triage-runbook.md` in the consuming repository
(name its path in `CLAUDE.md` or `AGENTS.md` if there are several). It lists
the repositories involved, runtime profiles and when each applies, capability
checks, how `/run` should start, check, and stop the full local stack, how to
reach it, test commands, feature flags, and observability. Start from
`skills/triage/references/runbook-template.md`. Triage reads it from the
assessed commit, so each run records the exact version it used.

To triage a repository that has no runbook yet, pass `--no-runbook`
(`/sf:triage WALLET-123 --no-runbook`). `/run` then works out how to start
the stack on its own, no other repositories are pinned, and no capability
checks run. Outside Claude Code, where there is no `/run`, the stack is
recorded as unavailable, so reproduction is UNCERTAIN.

### Policy, templates, and evaluation

- `skills/triage/references/worth-fixing-policy.md` is the shared check 3
  policy. Intentional design, rarity, recoverability, or low priority alone
  never justify rejection; unresolved product tradeoffs go to a human. When a
  human settles one, record it in the policy's Adjudications section and add
  the same case to `skills/triage/evals/adjudicated.json`.
- `skills/triage/templates/{accept,reject,reject-static,uncertain}.md` are
  the Linear comment templates. Edit them freely; placeholders are listed
  at the top of each file, and an unknown placeholder fails rendering
  instead of posting.
- `skills/triage/references/reviewer.md` is the reviewer instruction set and
  result schema.
- Each run keeps its bundle, stack record, reviewer results, evidence,
  rendered comment, Linear plan, and publish record in
  `.sf-triage/<issue>/<run>/` at the repository root, which ignores itself
  in Git. Reviewer worktrees are removed at the end of the run.
- The reject labels are named in `skills/triage/scripts/lib/linear.js`
  (`REJECT_LABELS`); rename them there to match the team's.
- `tests/run-tests.sh` covers the argument guards, validation and decision
  rules (UNCERTAIN checks and conflicting evidence included), templates and
  evidence ranking, the Linear plan and labels, package sealing, collecting
  results from reviewer worktrees, worktree cleanup, and the API capture
  and publish against a fake Linear (`tests/fake-linear.js`, so no test
  reaches the network), and checks that every adjudicated case still
  reaches its expected verdict. To score real eval
  runs, map case IDs to the verdicts triage produced and run
  `node skills/triage/scripts/triage.js score --cases skills/triage/evals/adjudicated.json --actual <verdicts.json>`.
  It fails on any wrong decision or on deciding where a human was required,
  and reports over-escalation and reviewer agreement separately.

## Configuration

Only `sf:create-ticket` uses configuration. It reads `.claude/sf.json` at the
consuming repository's root on every run, so edits apply immediately. The file
holds destination identifiers only, never credentials, and is meant to be
committed so the team shares one destination. The plugin does not commit it
or add it to `.gitignore`.

```json
{
  "linear": {
    "teamId": "<linear-team-id>",
    "projectId": "<linear-project-id>"
  }
}
```

- Missing file or keys: the first `sf:create-ticket` run resolves the team
  and project through Linear, asks only for what is ambiguous, saves the IDs,
  and creates the requested ticket in the same run. Names and URLs are
  accepted and resolved to IDs before saving.
- `"projectId": null` means "create issues without a project" on purpose; it
  is not treated as missing.
- A destination named in the request ("in the Wallet team") applies to that
  run only. Saved defaults change only when you ask to save or change them.
- Invalid settings (unknown team, project not in that team, no access) are
  reported with the exact key to fix; the skill never switches destination on
  its own. A temporary Linear outage leaves the file untouched.
- The root is resolved with `git rev-parse --show-toplevel`, so it works from
  subdirectories and from Git worktrees, and never reads another repository
  or the plugin directory.
- Other keys in the file are preserved on update.

To edit the destination, change the IDs in the file or ask
`sf:create-ticket` to change the saved team or project. An example is at
`config/sf.example.json`; placeholder values in angle brackets count as
missing until replaced.

## design-system-guidelines.md

`sf:design-principles` and `sf:ui-review` read the consuming project's
`design-system-guidelines.md`, in full, on every run. Name its path in the
project's `CLAUDE.md` or `AGENTS.md` if it is not at the repository root
(for example `packages/design-system/design-system-guidelines.md`);
otherwise the skills search the repository and use the document closest to
the code being edited. If no document exists the skills say so once and
follow the patterns already in the codebase. They never create one.

Project specifics belong in that document, not in the plugin: where the
design system package and the app's shared UI live, the token file, surface
rules (sheet widths, action limits, one primary CTA), which feedback goes
inline, to a blocking error, or to a toast, copy rules (spelling, casing,
vocabulary), accessibility and motion rules, the viewport widths to verify
at, and a review checklist at the end that `sf:ui-review` runs through.
Write rules as "must" or "should" so the skills can tell requirements from
recommendations. If a named Figma frame is the source for a change, the
skills treat it as winning over the written rules and report drift. When a
rule turns out wrong or missing during real work, the skills propose a
one-line edit to the document in the same change. A starting template is at
`skills/design-principles/references/guidelines-template.md`.

## Platform support

| Capability | Claude Code | Codex |
| :--------- | :---------: | :---: |
| The fourteen skills | ✅ | all but `sf:skill-usage`, which reads Claude Code session transcripts |
| Independent `sf:triage` reviewers as sub-agents | ✅ | untested |
| `sf:triage` local stack via `/run` | ✅ | follows the runbook directly |
| Automatic routing policy at session start | ✅ | no |
| Skill picker metadata (`agents/openai.yaml`) | n/a | ✅ |

Under Codex, invoke skills by name or in prose; the skills' own descriptions
carry the routing that the Claude Code hook reinforces.

## Layout

```text
plugins/sf/
├── .claude-plugin/plugin.json
├── config/sf.example.json
├── hooks/
│   ├── hooks.json
│   └── scripts/session-start.sh
├── skills/
│   ├── create-ticket/SKILL.md
│   ├── implement/SKILL.md
│   ├── pr-visuals/
│   │   ├── SKILL.md
│   │   ├── references/recording.md   # clips, the harness, and the compose spec
│   │   └── scripts/          # signals, recorder, run-clip, compose, and publish (.mjs)
│   ├── review/
│   │   ├── SKILL.md
│   │   └── scripts/snapshot.sh
│   ├── pr/SKILL.md
│   ├── pr-feedback-request/
│   │   ├── SKILL.md
│   │   ├── scripts/feedback-request.mjs   # posts the comment once per open PR, with gh
│   │   └── templates/feedback-request.md  # the comment
│   ├── design-principles/
│   │   ├── SKILL.md
│   │   └── references/guidelines-template.md
│   ├── ui-review/SKILL.md
│   ├── triage/
│   │   ├── SKILL.md
│   │   ├── references/       # reviewer.md, worth-fixing-policy.md, runbook-template.md
│   │   ├── templates/        # accept.md, reject.md, reject-static.md, uncertain.md
│   │   ├── scripts/          # triage.js and lib/ (decide.js, linear.js, linear-api.js)
│   │   └── evals/adjudicated.json
│   ├── bugfix/SKILL.md
│   ├── linear-sync/SKILL.md
│   ├── merge-requirements/
│   │   ├── SKILL.md
│   │   ├── scripts/merge-requirements.mjs   # standalone CI check, copied into a repository
│   │   └── templates/merge-requirements.yml # GitHub Actions workflow for it
│   ├── version/
│   │   ├── SKILL.md
│   │   └── scripts/version.js
│   └── skill-usage/
│       ├── SKILL.md
│       └── scripts/skill-usage.js
├── tests/                    # node --test suite for the triage, version, skill-usage, merge-requirements, pr-feedback-request, pr-visuals, and review scripts
├── LICENSE
└── README.md
```

Each skill directory also carries `agents/openai.yaml` for Codex.

## License

MIT, see `LICENSE`.
