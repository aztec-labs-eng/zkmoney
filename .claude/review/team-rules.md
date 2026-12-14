# Team review rules

The `review-as-team` skill and the team pass of `/start-review` read this file. Nothing loads it into a session's context.

Each `## <login>` section holds one reviewer's rules. A rule is a bullet with a bold headline, a count of the PR comments it came from, and a one-line description. Quote each source comment below the rule and cite its PR:

```markdown
## some-reviewer

- **Rule headline** (seen 2x) — What to do, and why.
  > "Quoted review comment." (owner/repo#123)
  > "Another quoted comment." (owner/repo#456)
```

The skills count a line outside a code block that starts with `- **` as a rule. While no rule exists, they skip the team pass.
