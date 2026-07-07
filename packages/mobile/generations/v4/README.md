---
title: "generations/v4 — the frozen v4 generation's physical JS install"
---

# generations/v4 — second physical install for the frozen generation

This directory is the **v4 root** the Metro generation resolver
(`wallet-mobile/metroResolvers/generationV4Resolver.js`) targets. Two `aztec.js` versions cannot
share one bare specifier, so the v4 stack gets its own physical install here; any module whose
origin path is under this root (or under `obsidion/sdk-mobile-v4/`) has its `@aztec/*` imports
resolved into `node_modules/` below — transitively, so v4's internal `@aztec/foundation` /
`@aztec/bb.js` imports land on the v4 copies, never the shared v5 workspace forks.

`node_modules/` is populated by an isolated `npm install` of the published v4 `@aztec/*` tarballs
(gitignored, outside the pnpm workspace globs — run `npm install` here). The `@obsidion/sdk` v4
snapshot (the `sdk-impl-v4` link target for `obsidion/sdk-mobile-v4`) is not vendored yet — that's
the remaining sourcing choice (vendored copy of the v4 worktree's sdk vs a published tarball).

The resolver is verified against this real install in
`wallet-mobile/test/generationV4RealInstall.test.ts` (skips when `node_modules/` is absent).
