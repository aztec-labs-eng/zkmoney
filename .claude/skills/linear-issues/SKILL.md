---
name: linear-issues
description: Write a change's Linear issues in the team's shape - an umbrella with one sub-issue per PR, each with a plain title, a short body and an Excalidraw diagram. Use when the user asks to create or update the Linear issues for a plan or a branch, and when create-pr finds a branch with no sub-issue.
argument-hint: "[umbrella ZKM-n] [plan or branch]"
---

# Write the Linear issues

Each PR implements one sub-issue, and each sub-issue has exactly one PR. Its parent is the umbrella: the outcome that all its PRs reach together. A change of one PR still has an umbrella. `pr-policy` fails a PR whose sub-issue has no parent or no diagram, or that another PR already names.

The input is an agreed plan, or a branch whose code already exists. For a branch, read `git log` and the diff against its base to learn what each PR changes.

## 1. Find what exists

Search the zk-money team with `list_issues` and the change's key terms, and look for an issue ID in the branch name and the conversation. If an open issue covers the umbrella or a sub-issue, show it and ask whether to reuse it. Reuse every issue the engineer confirms, and update its body only where it no longer matches the change.

Done when you know which issues to create and which to reuse.

## 2. Draw a diagram per issue

Draw one with the `excalidraw-skill` skill and render it to PNG. Upload each through `prepare_file_upload`, then PUT the bytes with its headers verbatim within 60 seconds. Finish one upload before you prepare the next. Put the returned Markdown in the body.

## 3. Write each title and body

The title states the outcome, verb first, as `writing-well` describes. The body opens with the problem and the outcome a person sees, then the diagram, then the done-when. File lists, decisions and the implementation plan go last, in a collapsible section:

```markdown
+++ Agent notes

Details for the agent that implements it.

+++
```

Run a `writing-well` pass over every title and every sentence outside the agent notes.

## 4. Save the issues

Use `save_issue`: the umbrella first, then each sub-issue with `parentId` set to the umbrella and `blockedBy` set to the sub-issue its PR stacks on. Assign each issue to the person who asked for it. Set the project and status only as the engineer said.

Done when every issue exists, each body shows its diagram, and you have listed each issue's ID with what it does.
