---
name: plan-task
description: Agree a plan with the engineer without changing anything, then, on an explicit go, write it to Linear as an umbrella issue with one sub-issue per PR. Use when the user describes a new task, feature, fix or refactor to build, or asks for a plan, before any code changes.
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

1. **Check for duplicates.** Search the zk-money team with `list_issues` and the plan's key terms. If an open issue covers the umbrella or a sub-issue, show it and ask whether to reuse it.
2. **Draw a diagram per issue** with the `excalidraw-skill` skill, and render each to PNG. Upload each through `prepare_file_upload`, then PUT the bytes with its headers verbatim within 60 seconds. Finish one upload before you prepare the next. Put the returned Markdown in the body.
3. **Write each title and body.** The body opens with the problem and the outcome a person sees, then the diagram, then the done-when. File lists, decisions, and the implementation plan go last, in a collapsible section:

   ```markdown
   +++ Agent notes
   
   Details for the agent that implements it.
   
   +++
   ```

   Run a `writing-well` pass over every title and every sentence outside the agent notes.

4. **Create the issues** with `save_issue`: the umbrella first, then each sub-issue with `parentId` set to the umbrella and `blockedBy` set to the sub-issue its PR stacks on. Set the project, assignee, and status only as the engineer said.

Done when every issue exists, each body shows its diagram, and you have listed each issue's ID with what it does.

---

The read-only contract follows `/discuss` in github.com/nventuro/dotfiles (`claude/skills/discuss/SKILL.md`). MIT License, Copyright (c) 2026 Nicolás Venturo.
