---
title: Pinned contract artifacts
---

# Pinned contract artifacts

The compiled artifacts of the contracts a chain runs are committed under `packages/contracts/pinned/`. `pnpm build-contracts`, `pnpm bootstrap`, CI and the deploy workflows extract them into `packages/contracts/src/artifacts/target/` and never compile those packages. A deployed class id therefore changes only when someone re-pins on purpose, not when the Aztec toolchain, aztec-nr or a build script changes.

## Which packages

`pins.json` lists them: the account contract, the three FPCs, both paylink escrows, the OIDC key registry, the link locator and the two oxide contracts. Test-only contracts and the circuits still compile, cached per package by `.github/scripts/noir-cache.mjs`. The circuits' verification keys are pinned separately in `@obsidion/core/constants`.

## What is checked

`packages/contracts/scripts/pinned-contracts.mjs` records three things per package:

- `source`: a digest of what the compile reads. That is the package's `Nargo.toml` and `src/**/*.nr`, the same for each local `path` dependency, the tag of each git dependency, and the compile flags. The toolchain version is not part of it.
- `sha256` of each artifact JSON.
- `classId` of each artifact.

Every extract checks `source` and `sha256`, so a build fails when a pinned package's sources moved without a re-pin. The canonical `@obsidion/contracts` test and the deploy workflows also recompute every class id (`pinned-contracts.mjs verify`).

## Re-pin

A re-pin deploys a new class: account migration, FPC redeploy, a new paylink escrow class or a new link-locator address, depending on the package. Decide that first.

1. Put the pinned Aztec toolchain on `PATH`. `pnpm bootstrap` does this.
2. Run `pnpm --filter @obsidion/contracts pin:contracts <package...>`. It compiles exactly those packages, regenerates their TS wrappers, and rewrites their archives and `pins.json` entries. Omit the names to re-pin every package.
3. Review the class ids it prints and commit `packages/contracts/pinned/`.

Re-pinning unchanged output gives identical bytes, so a re-pin with no source change produces no diff.

`scripts/update_versions.sh` rewrites the aztec-nr tag in every `Nargo.toml`, so an Aztec bump changes the `source` of every pinned package. Builds then fail until you re-pin, or until you restore the old tag in the pinned packages that should keep their class.
