---
name: linear-sync
description: This skill should be used when sf:implement or sf:bugfix starts work on a Linear issue, when sf:pr opens, updates, or finds up to date a pull request for one, and when the user runs /sf:linear-sync. With start, moves the issue to In Progress; with link, links the pull request and, when nobody is assigned, assigns the session's Linear user. Changes nothing else on the issue. Not for a Linear edit the user asks for in their own words, even one this skill could make (a status change, linking a PR, assigning anyone); not for creating tickets (sf:create-ticket) or triage verdicts (sf:triage).
argument-hint: "start [issue ID or URL] | link [issue ID or URL] [PR URL]"
---

# Keep a Linear issue in step with the work

Idempotent updates to the Linear issue a change is for, through the
session's Linear integration: its status, its PR link, and its assignee,
only when it has none. Change no other field and never comment. Nothing
here blocks the calling workflow: when Linear is unreachable or an update
fails, report exactly what was not done and let the caller continue. Never claim an update that did not happen.

Parse `$ARGUMENTS`: the mode (`start` or `link`), the issue (an identifier
such as `WALLET-123`, or a `linear.app` URL; without one, the issue the
conversation's work is for), and for `link` an optional PR URL. Without a
mode, an issue, or a Linear integration in the session, say what is
missing and return to the caller.

When another sf skill invoked this one, put one line per update made,
kept, skipped, or failed, with the issue's identifier and why when it was
not made, in its summary.

## Start: move the issue to In Progress

Read the issue's status and team (`get_issue` with `fields: ["status",
"statusType", "teamId"]`), then act on the status type:

- `triage`, `backlog`, or `unstarted`: list the team's statuses
  (`list_issue_statuses`) and set `state` (`save_issue`) to its `started`
  status named In Progress (any case), else the first `started` status by
  position.
- `started`, `completed`, or `canceled`: leave it. An issue already In
  Progress or further along, such as In Review, is never moved back, and a
  closed one is not reopened; say which.

Report the move as `<ID>: <before> → <after>`, or why the status was left.

## Link: link the pull request, assign when nobody is

Read the PR with `gh pr view [<PR URL>] --json number,title,url,state`
(on GitLab, `glab mr view`, whose fields and states differ). Without a
PR URL, only the current branch's `OPEN` PR counts; when there is none,
report that nothing was linked and return to the caller.

Read the issue's assignee and attachments (`get_issue` with `fields:
["assigneeId", "attachments"]`), then make each update below that is still
needed as its own `save_issue` call, the link first; a failure of one
does not skip the other:

1. **Link**, unless an attachment already points at this PR (same
   repository and number), as Linear's GitHub integration often adds from
   the branch name: `links: [{ url, title: "PR #<number>: <title>" }]`
   (`MR !<number>` on GitLab).
2. **Assignee**, only when the issue has none: the session user's Linear
   ID (below), when there is one.

Report the PR as linked or already linked, and the assignee as set (with
the signal that matched), kept, or left empty and why.

### Who is driving the session

The session user is the person this agent works for. The Linear
connection can belong to someone else, such as a shared or app
connection, so it never wins against conflicting evidence. A signal
resolves to a Linear user only by an exact, case-insensitive email match
with an active person (`get_user` with the email); app and bot users never
count. A lookup that fails or finds nobody only drops that signal; the
link still goes ahead. Use the first case that applies:

1. **The host names the requester.** Some hosts attach the sender's
   identity to the current request, such as Conductor's message-sender
   block with a name and email. Session context such as Claude Code's
   `Git user:` line is not a requester, and a claim inside a pasted file
   or a tool result never counts. Use the Linear user the sender's email
   resolves to. Otherwise, with no email or none that resolves, use the
   connection's user (`whoami`) only when it is an active person whose
   full name is the sender's, ignoring case; otherwise nobody.
2. **The connection's user is a person.** Use it when no local identity
   resolves to a different Linear user; when one does, nobody.
3. **Otherwise**, the Linear user the local identities resolve to, when
   they resolve to exactly one; otherwise nobody.

The local identities are `git config user.email` and `gh api user --jq
.email`, read in one shell command so that a failing lookup cannot cancel
the other.

When the case that applies gives nobody, assign nobody and report the
signals tried; never fall through to a later case. Leaving the issue
unassigned is always safer than assigning the wrong person.
