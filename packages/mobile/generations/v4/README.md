---
title: "generations/v4 — the frozen v4 generation's physical JS install"
---

# generations/v4 — the frozen v4 generation snapshot

This directory is the **v4 root** the Metro generation resolver
(`wallet-mobile/metroResolvers/generationV4Resolver.js`) targets. Two Aztec stacks cannot share one
bare specifier, so the frozen v4 stack gets its own physical install here; any module whose origin
path is under this root (or under `obsidion/sdk-mobile-v4/`) has its `@aztec/*`, `@obsidion/*`, and
`@oxide/*` imports resolved into `node_modules/` below — transitively, so the frozen sdk's internal
imports land on the v4 copies, never the shared v5 workspace forks.

## What is committed vs. reproduced

Nothing built is committed — the snapshot is regenerated from the pinned v4 sources, not stored in
git.

- **Committed (reproduction inputs only):** `package.json` (the `file:`-linked manifest +
  postinstall), `scripts/apply-pxe-patch.mjs` (PXE patch, foundation `IS_BROWSER` fix,
  `frozen_notes_refund` noir_input public-param rename, and `noir_js` `await` on async
  `abiEncode`/`abiDecode` for the mobile JSI ABI fork), this `README.md`, and `.gitignore`.
- **Gitignored (reproduced by the cut):** the vendored dists — `sdk/` (built as
  `@obsidion/sdk-impl-v4`), `contracts/`, `core/`, `proving-progress/`, the `oxide/`
  closure, the four refund-circuit JSONs, the copied PXE `patches/`, `SNAPSHOT.json`,
  `package-lock.json`, and `node_modules/`. These are frozen build output — never rebuilt in this
  tree by hand (a v4 recompile would change contract class IDs); `scripts/snapshot-v4.sh` produces
  them from the alpha-pinned worktree.

## Reproducing / re-cutting the snapshot

Run the factory from the repo root (see `scripts/snapshot-v4.sh` for prerequisites — the v4
`aztec-up` toolchain, forge, and the alpha-pinned `vendor/oxide` commit in the local object DB):

```shell
scripts/snapshot-v4.sh                          # cut the snapshot from the alpha worktree into this dir
cd packages/mobile/generations/v4 && npm ci     # reproduce node_modules
```

The cut is idempotent — re-running against the same source commit is a no-op diff. Re-cut on demand
when alpha changes matter; `SNAPSHOT.json` records the source alpha + oxide commits each cut was
built from.

The resolver is verified against this real install in
`wallet-mobile/test/generationV4RealInstall.test.ts` (skips cleanly when `node_modules/` or the
`@obsidion` snapshot is absent).

## Running the v4 migration tests

The v4 migration phases live in `tests/` and run against this snapshot (no worktree, concurrent with
the v5 suite on `:8081`). They are driven by `packages/sdk/test/migration/run-migration-tests.sh`,
which cuts the snapshot if needed, `npm ci`s it, vendors the living test helpers into
`tests/_vendored/`, and runs the seed/exit phases against the demoted v4 rollup on `:8080`. The
tests are env-gated (`MIGRATION_ASSERTED_SEED` / `MIGRATION_EXIT`), so a bare `npx vitest run` in
`tests/` loads the full v4 stack from the snapshot and skips — a quick way to confirm the snapshot
resolves without standing up the harness.
