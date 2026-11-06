---
name: skill-usage
description: Report which skills the current session called, how many times, and the tokens attributed to each, when the user runs /sf:skill-usage or asks which skills this session used or how many tokens they cost. Reads the session's Claude Code transcript and prints a table of calls and output, input, cache write, and cache read tokens per skill. Read-only.
argument-hint: "[--session <id>]"
---

# Report skill usage

Run the helper and relay what it prints. Do not count calls or tokens any
other way (reading the transcript yourself, estimating, or reusing an
earlier answer): the helper deduplicates the transcript's records and
applies the attribution rules, and nothing else does.

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/skill-usage/scripts/skill-usage.js"
```

It reports the current session. Only when the user names another session
by its id, append `--session <id>`; ignore any other `$ARGUMENTS`.

- **`ok: true`**: reply with `table` exactly as returned, one table row per
  line, then a blank line, then `method` exactly as returned. Add nothing
  else.
- **`ok: false`, or no JSON**: report `error` (or the command's output) and
  stop.

For follow-up questions, the other fields are: `rows` and `totals`, the
table's numbers unrounded (`calls`, `output`, `input`, `cacheWrite`,
`cacheRead`, and `total` per skill), and `session`, the id and transcript
path that were read.
