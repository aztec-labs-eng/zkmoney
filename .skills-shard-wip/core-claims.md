# Skills shard: process skills (create-pr, linear-issues, finish-pr, write-tests, pr-screenshots, test-audit)

Classes: R = restates code/types/docs, E = enforceable (E✓ = an existing check covers it, E✗ = no check yet), J = judgment. Line numbers are at a71e2ce283. pr-policy = `.github/scripts/pr-policy.mjs` (report-only, ENFORCE=false); hook = `.github/scripts/pr-create-check.mjs` (PreToolUse deny on `gh pr create|edit`).

## .claude/skills/create-pr/SKILL.md (5425 B)

### description (253 B)
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| D1 | opens a draft PR | E✓ | hook `problems()`: "the PR is not a `--draft`" | delete from description |
| D2 | stacked with sibling sub-issues' PRs | E✓ | pr-policy `stack` + `siblings` rows | delete |
| D3 | assigned to the requester | E✓ | pr-policy `assignee` row (non-empty, human-only) | delete |
| D4 | Motivation/Approach/Changes body | E✓ | pr-policy `bodyRule` headings | delete |
| D5 | an Excalidraw diagram | E✓ | `bodyRule` "has no image" | delete |
| D6 | the ci-draft label | J | consent of the requester; no rule requires CI on every draft | keep in body |
| D7 | use when asked to open/create/submit a PR | J | trigger | keep |
Tightened: "Open the current branch's PR the way pr-policy and the gh pr create hook require. Use when asked to open, create or submit a PR."

### body
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| 1 | one PR per sub-issue, one sub-issue per PR | E✓ | pr-policy `unique issue` (open or merged PRs naming the issue) | delete |
| 2 | the umbrella is the sub-issue's parent | E✓ | pr-policy `linear parent` | delete |
| 3 | gather context in parallel: git status (no -uall), log and diff vs base | J | generic procedure | trim to one line |
| 4 | find the sub-issue; none → run linear-issues | J | | keep |
| 5 | an existing PR naming the sub-issue → stop; follow-ups are new commits | E✓ | pr-policy `unique issue` | delete the search command, keep "stop" |
| 6 | done when you know sub-issue, umbrella, base, commits | J | | delete |
| 7 | the hook refuses a PR unless start-review reviewed HEAD or an ancestor | R | pr-create-check.mjs `reviewed()` L90-105 | delete, hook says it |
| 8 | `cat local-review-head` + `merge-base --is-ancestor` | R | same | delete |
| 9 | no review → run start-review, wait for triage and address-review | J | | keep one line |
| 10 | commits after the reviewed one → ask whether they need review | J | | keep |
| 11a | at least one diagram image in the body | E✓ | `bodyRule` "has no image" | delete |
| 11b | the diagram shows the change (code-change or before/after) | J | | keep |
| 12 | PNG on `<branch>-pr-assets`, linked through the commit | E✗ | 10-line bash block copied from pr-screenshots | script: `node .claude/scripts/pr-assets.mjs <issue> <png>...` |
| 13 | title `type(scope): subject (ZKM-n)` | E✓ | `titleRule` TITLE + TITLE_ISSUE | delete |
| 14 | title under 70 characters | E✗ | not in `titleRule`; 76 of the last 150 merged titles exceed it | add MAX_TITLE_CHARS to `titleRule` (pr-policy + hook) |
| 15 | use `$ARGUMENTS` as the title | J | skill argument | keep |
| 16 | name the sub-issue, never the umbrella | E✓ | `linear parent` fails an issue without a parent | delete |
| 17 | exactly the three sections | E✗ | `bodyRule` checks presence only; 11 of 150 merged bodies add other H2s | `bodyRule`: no other `##` section |
| 18 | at most 400 words without code, images, closing links | E✓ | `proseWords`, MAX_BODY_WORDS | delete |
| 19 | Motivation: the problem, 2-4 sentences | J | | keep short |
| 20 | Approach: concepts not files, 2-4 sentences | J | | keep short |
| 21 | diagram under Approach, alt text states its point | J | | keep |
| 22 | Changes: `**area**: what and why` bullets | J | | keep in template |
| 23 | `Closes <sub-issue>` and `Part of <umbrella>` lines | E✗ | only stripped from the word count; 64/150 merged bodies have them | `bodyRule` + `evaluate`: Closes names the title's issue, Part of names the Linear parent |
| 24 | the magic word takes a bare ID or URL, not a Markdown link | E✗ | | same check rejects `Closes [..](..)` |
| 25 | body says what the code is; decisions and history go in Linear | J | | keep |
| 26 | no footer | E✓ | `bodyRule` "has a tool footer" | delete |
| 27 | no checklist | E✗ | 33/150 merged bodies hold `- [ ]` items | `bodyRule`: no task-list items |
| 28 | no test plan | E✗ | | `bodyRule`: no Test plan heading (and no extra section, 17) |
| 29 | word-count awk one-liner | R | `proseWords` in pr-policy; the hook reports the count | delete |
| 30 | writing-well pass over title and body | J | | keep |
| 31 | `git push -u origin HEAD` | J | generic | keep inline |
| 32 | open as a draft | E✓ | hook `--draft` | delete |
| 33 | one gh stack per umbrella, ordered | E✓ | pr-policy `stack`, `siblings` | delete the rule, keep how |
| 34 | find siblings by searching their IDs | E✓ | pr-policy `openPrsFor` → `siblings` row | delete |
| 35 | lone PR: `gh pr create --draft --base main --title --body-file` | R | hook requires each flag | keep the command only |
| 36 | siblings: build on top branch, `gh stack link`, edit, `gh pr ready --undo` | J | gh-stack procedure | keep |
| 37 | never `--base <feature branch>` | E✓ | hook "the base is a feature branch" | delete |
| 38 | check a stack with `gh stack view` | R | gh stack --help | delete |
| 39 | assign the requester | E✓ | pr-policy `assignee` | keep the command |
| 40 | add `ci-draft`; the request is consent | J | consent, not a rule | keep |
| 41 | done when gh pr view shows draft, label, assignee | J | | trim |
| 42 | MIT attribution to dbanks12/agent-config | J | license notice | keep |

## .claude/skills/linear-issues/SKILL.md (2428 B)

### description (294 B)
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| D1 | umbrella with one sub-issue per PR | E✓ | pr-policy `unique issue`, `linear parent` | delete |
| D2 | plain title, short body | J | | keep |
| D3 | an Excalidraw diagram | E✓ | pr-policy `linear diagram` (sub-issue) | delete |
| D4 | use for a plan/branch, or when create-pr finds no sub-issue | J | trigger | keep |
Tightened: "Write the Linear umbrella and sub-issues for a plan or branch. Use when asked to, or when create-pr finds no sub-issue."

### body
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| 1 | one sub-issue per PR and back | E✓ | `unique issue` | delete |
| 2a | every sub-issue has a parent | E✓ | `linear parent` | delete |
| 2b | the umbrella is the shared outcome | J | | keep |
| 3 | a one-PR change still has an umbrella | E✓ | `linear parent` | delete |
| 4 | "pr-policy fails a PR whose sub-issue has no parent or diagram, or that another PR names" | R | pr-policy rows | delete |
| 5 | input is a plan or branch; read log/diff | J | | keep |
| 6 | search list_issues, ask before reusing, update only stale bodies | J | | keep |
| 7 | done when you know what to create/reuse | J | | delete |
| 8a | each sub-issue shows a diagram | E✓ | `linear diagram` | delete |
| 8b | the umbrella shows a diagram too | E✗ | `linearParent` reads only the sub-issue description | pr-policy: read the parent's description, fail without an image |
| 9 | prepare_file_upload, PUT with headers verbatim within 60 s, one at a time | R | the Linear MCP tool's own description says each | delete |
| 10 | title states the outcome, verb first | J | | keep |
| 11 | body: problem/outcome, diagram, done-when | J | | keep |
| 12 | details last in a `+++ Agent notes` section | J | | keep |
| 13 | writing-well pass | J | | keep |
| 14 | save_issue: umbrella first, sub-issues with parentId | E✓ | `linear parent` | keep the call |
| 15 | blockedBy = the sub-issue its PR stacks on | E✗ | no check reads Linear relations | not converted: needs the stack order and Linear relations in pr-policy, for an ordering hint the `siblings` row already bounds |
| 16 | assign the requester | J | | keep |
| 17 | set project and status only as told | J | | keep |
| 18 | done when each issue exists with its diagram | J | | trim |

## .claude/skills/finish-pr/SKILL.md (4212 B)

### description (150 B)
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| D1 | Greptile to 5/5 | E✓ | greptile-gate.mjs `verdict` | keep (trigger word) |
| D2 | use when asked to finish/ready/land/merge | J | trigger | keep |

### body
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| 1 | run the argument-named steps; default greptile ci | J | | keep |
| 2 | argument meanings | J | | keep |
| 3 | fix only real problems; style is rejected | J | | keep |
| 4 | review happens before the PR, in start-review | J | | keep one line |
| 5 | ready/greptile/@greptileai | J | | keep |
| 6 | read the score from greptile_confidence_score | R | greptile-gate.mjs `parseSummary` | replace with `greptile-gate.mjs --dry-run` |
| 7 | list open Greptile threads via GraphQL | R | greptile-gate.mjs QUERY reviewThreads | keep the listing (the gate only counts), drop the score command |
| 8 | fix real problems, reply with the commit or a reason | J | | keep |
| 9 | resolve each answered thread | E✓ | greptile-gate fails on open threads | keep the mutation name |
| 10 | re-request review; treat summary findings the same | J | | keep |
| 11 | poll every 30 s, stop after 30 min | J | | keep |
| 12 | done at 5/5 with no open thread on the head | E✓ | greptile-gate `verdict` | one line naming the gate |
| 13 | add ci-draft to a draft | J | | keep |
| 14 | watch with gh pr checks, read --log-failed | J | | keep |
| 15 | a pr-policy failure names the rule | R | pr-policy summary rows | delete |
| 16 | small clear fix or report | J | | keep |
| 17 | a flake gets a retry entry, not a rerun | R | duplicate of AGENTS.md "Tests" bullet 4 | delete |
| 18 | a passing rerun leaves the earlier failure red | J | unverified claim about CI3's status | keep |
| 19 | merge needs 5/5, approval, green checks, no conflicts | E✓ | ruleset "Protect Main": 1 approval, required status `ci`; greptile-gate (report-only) | keep one line |
| 20 | use the allowed merge method | R | ruleset allowed_merge_methods merge/squash/rebase | delete |
| 21 | never `--admin` or bypass | E✗ | ruleset bypass actors unreadable with this token | not converted: a ruleset setting only an admin can confirm (decision for Michael) |
| 22 | done when merged | J | | delete |
| 23 | report shape | J | | keep |
| 24 | MIT attribution | J | license notice | keep |

## .claude/skills/write-tests/SKILL.md (1461 B)

### description (167 B): 1 claim, J (trigger). Keep.

### body
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| 1 | follow the guidelines' Testing strategy | J | pointer | keep |
| 2 | no test that only checks call counts; counting a public effect is fine | J | a lint cannot tell a count of a subscriber (public effect) from a count of an internal call | keep |
| 3 | no assertions on private fields | J | bracket access and casts defeat a reliable lint | keep |
| 4 | no copy of production code | J | | keep |
| 5 | grep for an existing test of the unit first | J | | keep |
| 6 | merge input-only variants into it.each | J | | keep |
| 7 | no src exports or flags for tests; DI is fine | E✓ | lint-config `local/test-export` (`*ForTests` exports and members) | keep the DI clause only |
| 8 | test files under 600 lines | E✗ | 86 of 1953 test files exceed 600 on main | debt-check `test-size`: a test file the change adds or grows may not end above 600 lines |
| 9 | measure coverage, delete tests that add nothing | J | test-audit | keep |
| 10 | place per CLAUDE.md "When adding or moving tests" | R | stale: CLAUDE.md has no such section | delete |
| 11 | a test lives with the package that owns the behavior | R | AGENTS.md "Package layering": "Tests live in the package that owns the code" | delete |
| 12 | sandbox, network, Docker or credential tests go in their suite | E✓ | scripts/stand-ins-only.sh refuses anvil, aztec, docker in unit runners | delete |

## .claude/skills/pr-screenshots/SKILL.md (7056 B)

### description (258 B)
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| D1 | before/after wallet screenshots in a PR; when to use | J | trigger | keep |
| D2 | also for any other image, such as a diagram | E✗ | the assets push is a procedure | becomes `pr-assets.mjs`; drop from description |

### body
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| 1 | before first, after on the last commit, same routes/states/viewports | J | | keep |
| 2 | 402x879 phone, 1280x832 desktop, "as CLAUDE.md does" | J | CLAUDE.md has no viewports (stale citation) | keep values, drop citation |
| 3 | write outside the repo; set SCRATCH per call | R | ui-capture README L30: --output-dir must be outside the repo | delete |
| 4 | pnpm bootstrap in a new worktree | R | AGENTS.md "Bootstrap a worktree" | delete |
| 5 | no sandbox; use run for flows fixtures can't show | J | | keep |
| 6 | commit edits first; git restore deletes them | J | | keep |
| 7 | git restore to the merge base and back | J | procedure | keep |
| 8a | dev server reads packages from source except contracts | R | AGENTS.md "Commands" | delete |
| 8b | contracts change → second worktree at base | J | | keep |
| 9 | run pnpm ui:capture; README has scenarios and plans | R | packages/web-wallet/scripts/ui-capture/README.md | keep pointer |
| 10 | one run per batch (~20 s start) | R | README L20 | delete |
| 11 | quote --path (zsh globs ?) | J | | keep |
| 12 | a new output folder per run | R | README L30 | delete |
| 13 | file naming per viewport/route, single path → final.png | R | README L20 | delete |
| 14 | failed fixture, blocked request or console error fails the run | R | README / capture.mjs | delete |
| 15 | look at each screenshot; unknown query params repeat a screen | J | | keep |
| 16 | --plan, goto, screenshot steps, finalScreenshot | R | README plan fields L58 | delete |
| 17a | mount a screen without a demo route via capture.html + capture-entry.tsx, stylesheet order | J | procedure | keep |
| 17b | never commit capture.html / capture-entry.tsx; delete them after | E✗ | | packages/web-wallet/.gitignore entries |
| 18 | import order mirrors walletBoot.tsx | J | | keep |
| 19 | --ready selector; one final.png per viewport | R | README L58 | delete |
| 21 | the assets branch applies to any PR image | J | | keep |
| 22 | don't commit images to the PR branch | J | | keep |
| 23 | mktree/commit-tree push to `<branch>-pr-assets`, parent = tip, `${C:?}`, verify with ls-remote | E✗ | bash block | script `.claude/scripts/pr-assets.mjs` |
| 24 | link through the commit with ?raw=true | E✗ | | the script prints the Markdown links |
| 25 | alt text = the difference a person sees | J | | keep |
| 26 | internal repo: logged-out requests get 404 | J | | delete |
| 27 | don't delete the -pr-assets branch | J | | keep |

## .claude/skills/test-audit/SKILL.md (7209 B)

### description (158 B): 2 claims, J. `disable-model-invocation: true` keeps it out of the model's context. Keep.

### body
| # | claim | class | evidence | mechanism |
|---|---|---|---|---|
| 1a | the goal is fewer tests | J | | keep |
| 1b | delete only coverage-redundant tests | R | remove_tests.py refuses others (L18-21) | one clause |
| 2 | keep a test only for a rule no other test asserts | J | | keep |
| 3 | coverage must not drop | E✓ | analyze.py compare exits 1 on a loss | keep the command |
| 4 | change test files only | J | | keep |
| 5 | vi.mock of own modules → report as debt | J | | keep |
| 6 | an audit that adds code has failed | J | | keep |
| 7 | node --test packages need another hook | J | | keep |
| 8 | scratch in $S, leave changes unstaged | J | | keep |
| 9 | suite suffixes .pg/.anvil/.sandbox and their needs | R | vitest configs and package.json scripts | delete |
| 10 | measure churn before moving files | J | | keep |
| 11 | churn.py usage | R | churn.py docstring | keep command |
| 12 | mirror src: one folder per area, app/, harness at top | J | | keep |
| 13 | git mv and fix relative paths | J | the suites' import errors verify it | keep |
| 14 | grep docs and CI for old paths | J | | keep |
| 15 | done when counts match | J | | keep |
| 16 | build workspace deps first | J | | keep |
| 17 | run-pertest/analyze report usage | R | script headers | keep commands |
| 18 | run-pertest exit codes 1/2 | R | run-pertest.sh L5 | delete |
| 19 | baseline green or explained | J | | keep |
| 20 | 3-4 subagents with reviewer-brief | J | | keep |
| 21 | verify subagent claims; they misjudge ownership | J | | keep |
| 22 | remove_tests.py refuses a non-redundant title | R | remove_tests.py docstring | delete |
| 23 | MANUAL rows (it.each) by hand | R | remove_tests.py docstring | delete |
| 24 | drop helpers only deleted tests used; noUnusedLocals check | E✓ | lint-config `@typescript-eslint/no-unused-vars` on the `tests` lists | keep for packages without a tests list |
| 25 | Prettier clean | E✓ | lint-config `prettier/prettier` | delete |
| 26 | swap mocks only when asked | J | | keep |
| 27 | re-measure after each swap | J | | keep |
| 28 | verify commands | R | script headers | keep commands |
| 29 | compare exits 0, setup counted, LOST → restore | R | analyze.py docstring | trim |
| 30 | run each suite once normally | J | | keep |
| 31 | report contents | J | | keep |
| 32 | delete $S dirs | J | | keep |
| 33 | never `pnpm add` coverage (prepare resets vendor/oxide) | J | package.json `prepare` | keep |
| 34 | interrupted run leaves pertest files | R | run-pertest.sh trap | gitignore them; delete |
| 35 | coverage counts transformed bytes | R | analyze.py docstring | delete |

## .claude/skills/test-audit/reviewer-brief.md (2749 B)
16 claims: 1 R (redundancy marking restates analyze.py), 15 J (read-only rule, blind spots ×6, verdicts ×3, aggressiveness, output format, observations). Keep.

## Scripts (claims 0)
analyze.py 5693, churn.py 1580, pertest.setup.ts 1997, remove_tests.py 2664, run-pertest.sh 1356.
