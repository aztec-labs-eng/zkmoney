---
title: Vendored Claude Code plugins
---

# Vendored Claude Code plugins

The repository pins the `sf` Claude Code plugin its sessions load, so agents follow one workflow
whatever each person has installed. [vendir](https://carvel.dev/vendir) copies it from
[aztec-labs-eng/skills](https://github.com/aztec-labs-eng/skills/tree/main/plugins/sf) into
`vendor/claude-plugins/plugins/sf`, as `vendir.yml` at the repository root configures, and
`vendir.lock.yml` records the commit the pin resolved to. The vendored files are committed.
`vendir.yml` leaves out the files sessions don't need, such as the plugin's README, license,
diagrams and tests. It excludes files by path, and a folder whole only when nothing in it is used,
so a runtime file a release adds still arrives. Add each new unneeded file there.

## How Claude Code loads it

`vendor/claude-plugins/` is a local plugin marketplace named `obsidion-wallet`, whose
`.claude-plugin/marketplace.json` lists the plugin by relative path. `.claude/settings.json`
declares the marketplace under `extraKnownMarketplaces`, turns on `sf@obsidion-wallet`, and turns
off `sf@aztec-labs`, the copy most people install from aztec-labs-eng/skills, so the two never load
together. Claude Code loads the plugin in place from the checkout.

Claude Code reads a marketplace that a repository declares only in a folder whose trust prompt was
accepted, which headless and agent sessions such as Conductor's never show. `pnpm sf:sync` covers
every session: it registers the marketplace in your Claude Code configuration, installs
`sf@obsidion-wallet` at local scope, and turns off every other enabled `sf` plugin in this
repository's `.claude/settings.local.json`, so only the pinned copy loads. Until a clone on this
machine runs it, sessions that never accepted the trust prompt load no `sf`.

Claude Code keeps one `obsidion-wallet` marketplace per machine. Sessions that never accepted the
trust prompt load the copy in the clone that last ran `pnpm sf:sync`, and the script says when it
moves the marketplace from another clone.

In a git worktree, Claude Code resolves the marketplace path against the main checkout, so a
worktree's sessions load the main checkout's copy. To try a pin you changed in a worktree, start
`claude --plugin-dir vendor/claude-plugins/plugins/sf`.

## Commands

- `pnpm sf:sync` restores `vendor/claude-plugins/plugins/sf` to the commit `vendir.lock.yml` pins,
  discarding local edits, validates the plugin and the marketplace, loads it in Claude Code as
  above, and lists what differs from git. When the fetch fails, it still loads the copy in the
  checkout and exits 1. Run it in each clone you work in.
- `pnpm sf:update [version]` pins `sf` at the release tag `sf--v<version>`, or the latest release
  when no version is given, then loads it as `sf:sync` does. It needs `claude` on `PATH` to validate
  the release. If the fetch or validation fails, or the tag's `plugin.json` carries another version,
  it keeps the previous pin and copy. Commit `vendir.yml`, `vendir.lock.yml` and the vendored files
  together.
- `pnpm vendir <args>` runs the pinned vendir from the repository root.

aztec-labs-eng/skills is an internal repository, and vendir fetches it with git, so git needs read
access to it (`gh auth setup-git` sets that up). `scripts/vendir.sh` downloads the pinned vendir
release on first use into `~/.cache/obsidion-wallet/vendir/` and checks its sha256.

A session loads a changed copy at start, or after `/reload-plugins`.

## Never edit a vendored file

vendir replaces the whole directory on every sync. Change the plugin in aztec-labs-eng/skills,
release it there, then run `pnpm sf:update`.
