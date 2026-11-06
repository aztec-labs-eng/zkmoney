---
name: create-ticket
description: This skill should be used when the user asks to "create a Linear ticket", "make a ticket for", "file an issue in Linear", "open a Linear issue", or "write this up as a ticket". Also runs as /sf:create-ticket. Writes a short outcome-based issue and creates it in the repository's configured Linear team and project, resolving and saving that destination once when it is not yet configured. Optional, since implementation never depends on a ticket. Not for reading, updating, or implementing existing issues.
argument-hint: "<description> [in <team or project name or URL>]"
---

# Create a Linear ticket

Create a short, outcome-based Linear issue using the session's Linear
integration. Only this skill reads or writes the `sf` configuration file.
Never ask for it at session start, during implementation, or during review.

## 1. Read the repository configuration (fresh, every run)

Resolve the consuming repository's root, then read `.claude/sf.json` there:

1. Run `git rev-parse --show-toplevel`. It returns the checkout root from any
   subdirectory and, in a Git worktree, that worktree's own root. If the
   command fails (not a Git repository), use the current working directory.
2. Read `<root>/.claude/sf.json` with the file-reading tool. A missing file is
   the "Missing" state below, not an error.

Never read or write this file under the plugin's installation directory, the
home directory, or any other repository.

Expected shape:

```json
{
  "linear": {
    "teamId": "<linear team id>",
    "projectId": "<linear project id>"
  }
}
```

Classify what was read:

| State | Condition | Action |
| :--- | :--- | :--- |
| Configured | `linear.teamId` is a non-empty string and `linear.projectId` is a non-empty string or `null` | Use it. Do not ask the user to confirm it. `projectId: null` means create the issue with no project, by choice; it is a deliberate setting, not a gap. |
| Missing | File absent, no `linear` key, `teamId` absent or empty, `projectId` key absent or an empty string, or a value still wrapped in angle brackets (an unfilled placeholder) | Run setup (step 2) for the missing parts only. |
| Explicit destination in the request | The request names a team or project (name, key, or URL) | Use it for this run only. Saved defaults stay unchanged unless the user asks to save or change them. If the configuration is also missing, use the named destination for this run, offer to save it as the default, and run setup only for parts still unresolved. |

## 2. Setup (only for missing values)

Use the Linear integration to list teams and, within the chosen team,
projects. Ask only for what is missing or ambiguous:

- One team with access: use it without asking. Several: ask which.
- Projects: ask which project, or none. Accept names, keys, or Linear URLs
  and resolve them to stable IDs before saving. "None" is saved as
  `"projectId": null`.

Then persist: read the existing `.claude/sf.json` if present, set only
`linear.teamId` and `linear.projectId`, keep every other key untouched, and
write the file back with two-space indentation (create `.claude/` if needed).
Do not add the file to `.gitignore` and do not commit it; it is meant to be
committed by the team and holds identifiers only, never credentials. Then
continue with the requested ticket in the same run.

## 3. Verify the destination before creating

Fetch the team and, when set, the project through the Linear integration and
check that the project belongs to the team.

- **Invalid** (team not found, no access, project not found, or project not
  in that team): name the exact problem and the exact key that needs
  correcting, ask for just that correction, and resolve the answer to an ID
  before saving. Never pick a different destination silently.
- **Connection or integration failure** (tool unavailable, timeout, auth
  error): do not modify the configuration and do not start setup. Report the
  failure and provide the ready-to-create ticket text (step 4) so the user
  can paste it, without claiming the issue was created.

## 4. Write the issue

Title: one line, outcome-focused, no ticket-speak.

Description, in this order, each section short:

- **Context:** the relevant current behavior or background. For a bug,
  include reproduction steps and expected versus actual behavior here.
- **What:** observable desired outcomes as concise bullets; these are the
  acceptance criteria.
- **Why:** the user or business value in one or two lines.
- **How:** omit unless an implementation constraint or suggestion materially
  helps. When included, mark each item as a mandatory constraint or a
  suggestion so implementation choices stay open.

Derive the content from the request and conversation. Do not pad, and do not
invent requirements the user did not state.

## 5. Labels

List the workspace's existing issue labels. Apply the existing work-type
label that fits (bug, feature, improvement, chore, or the team's equivalents)
and, for UI or cosmetic work, the existing UI, design, or cosmetic label if
one exists. Never create labels or invent a taxonomy; if no label fits, apply
none.

## 6. Create and report

Create the issue in the resolved team and project. Report the issue
identifier, its URL, and the destination (team and project, or "no project").
If creation failed, say so and include the ready-to-create ticket text.
