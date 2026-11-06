---
name: version
description: Report the exact version of the sf plugin loaded in this session when the user runs /sf:version or asks which version, commit, or copy of sf they are using. Prints the manifest version, the commit (HEAD plus any uncommitted changes for a git checkout such as --plugin-dir, or the commit recorded for a marketplace install), where the plugin is loaded from, and a digest of its files. Read-only.
---

# Report the sf version

Run the helper and report what it prints. Do not work the version out any
other way (reading `plugin.json`, running `git` yourself, or reusing an
earlier answer): the helper inspects the copy of sf this session actually
loaded, and nothing else does.

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/version/scripts/version.js"
```

It takes no arguments; ignore `$ARGUMENTS`.

- **`ok: true`**: reply with `summary` exactly as printed. If `dirty` is
  true, list `changes` under it, one per line, as printed. Add nothing else.
- **`ok: false`, or no JSON**: report `error` (or the command's output) and
  stop.

For follow-up questions, the other fields are: `version` (from
`plugin.json`), `source` (`checkout`, `install`, or `unknown`), the full
`commit` (null when unknown), `branch`, `dirty` and `changes` (checkout
only, limited to the plugin directory), `installs` (Claude Code's install
records for this copy), `root`, and `digest`, a sha256 over every file in
the plugin (for a checkout, its tracked and untracked files that are not
ignored). Two copies with the same digest have identical files.
