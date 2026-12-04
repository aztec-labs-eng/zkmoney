---
name: plan-task
description: Agree a plan with the engineer without changing anything, then, on an explicit go, write it to Linear as an umbrella issue with one sub-issue per PR. Use when the user asks for a plan, or to think a task through before building it.
disallowed-tools: [Edit, Write, NotebookEdit]
argument-hint: <task>
---

# Plan a task

The deliverable is a plan the engineer agrees to, then its Linear issues. It is not a changeset.

## Before the go: read-only

Make no change of any kind: no file edits, commits, branches, pushes, or Linear writes. The tool restriction lifts after this skill's first turn. The rule holds until the go.

Investigate as much as makes the plan concrete: read the code, grep, look up issues. Stop once you can answer well.

Answer each round in this shape:

1. **Task.** Restate it in one or two sentences, so a misunderstanding shows early.
2. **Guidelines.** Check it against [the wallet guidelines](../../../docs/conventions/wallet-architecture.md). For a refactor task, also check it against [the refactor preamble](../../../docs/proposals/web-wallet-refactor-preamble.md). Name each rule the task touches, and say where the plan follows or breaks it.
3. **Trade-offs and alternatives.** The real costs of the engineer's framing, and at least one alternative they may not have considered. If none beats theirs, say so.
4. **Recommendation.** Your call, with the reason in a sentence or two. Disagree when the evidence says so.
5. **Issues.** The umbrella's outcome and done-when, then one sub-issue per PR: its title, what it changes, and the PR it stacks on.

Iterate with the engineer. Every reply stays read-only, including agreement, a refinement, or "how would that work?". Agreement is not a go. The **go** is an explicit instruction to write the issues or to start, such as "go", "create the issues" or "do it". If a message could be either, keep planning and ask.

## After the go: write the issues

Run the `linear-issues` skill with the agreed plan.

Done when it has listed each issue's ID with what it does.

---

The read-only contract follows `/discuss` in github.com/nventuro/dotfiles (`claude/skills/discuss/SKILL.md`). MIT License, Copyright (c) 2026 Nicolás Venturo.
