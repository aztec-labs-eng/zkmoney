---
title: Pinned contract artifacts
---

# Pinned contract artifacts

The compiled artifacts of every Noir package the wallet builds are committed under `packages/contracts/pinned/`. `pnpm build-contracts`, `pnpm bootstrap`, CI and the deploy workflows extract them into `packages/contracts/src/artifacts/target/` and never compile those packages. A deployed class id therefore changes only when someone re-pins on purpose. An Aztec bump moves the PXE, the compiler and aztec-nr, and leaves the pinned artifacts as they are.

## Which packages

`pins.json` lists them, and `pinnedContracts.test.ts` fails when a compilable package is missing from it. The deployed contracts are the account, the three FPCs, both paylink escrows, the OIDC key registry, the link locator and the two oxide contracts. The account's simulation stand-in and test-key twin are pinned so that they keep matching the pinned account. Test-only contracts are pinned so that CI compiles nothing. The circuits have no class id: their `pins.json` entries record only a sha256, and their verification keys stay pinned in `@obsidion/core/constants`. A re-pin of `golden_ticket` or `eligibility` rewrites that key.

A new Noir package must be pinned before CI passes. `.github/scripts/noir-cache.mjs` still caches any unpinned package a branch adds, and the CI contract job installs the Aztec toolchain only when it has something to compile.

## What is checked

`packages/contracts/scripts/pinned-contracts.mjs` records these per package:

- `source`: a digest of our own Noir source. That is the package's `Nargo.toml` and `src/**/*.nr`, the same for each local `path` dependency, the repository and directory of each git dependency, and the compile flags.
- `aztecVersion` and `deps`: the Aztec version and the tagged git dependencies the artifacts were built with. These are toolchain, like the compiler, and are not part of `source`.
- `sha256` of each artifact JSON.
- `classId` of each artifact.

Every extract checks `source` and `sha256`, so a build fails when a pinned package's own sources moved without a re-pin. When the tree names a newer Aztec version or dependency tag than a pin was built with, the extract prints a notice and keeps the pinned artifact. The canonical `@obsidion/contracts` test and the deploy workflows also recompute every class id (`pinned-contracts.mjs verify`).

## When a re-pin is needed

A build never re-pins by itself. It stops and names the command when a re-pin is needed:

- **You edited a pinned package's Noir source**, a local path dependency of it, or its compile flags. The build fails with "`<package>`: `<dir>` differs from the source it was pinned from", then names the re-pin command. Revert the edit, or re-pin.
- **You want a dependency change in a deployed artifact**, such as an aztec-nr fix after an Aztec bump. The build only prints a notice, and the artifact stays as pinned. Re-pin to adopt the change.
- **You added a Noir package.** `pinnedContracts.test.ts` fails until it is pinned. Pin it.

A failure that says "bytes differ from pins.json" means a committed archive changed without its entry. Restore `packages/contracts/pinned/` from git. Do not re-pin to make it pass.

## Re-pin

A contract re-pin deploys a new class: account migration, FPC redeploy, a new paylink escrow class or a new link-locator address, depending on the package. A circuit re-pin can change its verification key, and every contract that verifies the circuit must accept the new key. For `golden_ticket` and `eligibility`, the re-pin also rewrites the key in `@obsidion/core/constants`. Decide that first.

1. Put the pinned Aztec toolchain on `PATH`. `pnpm bootstrap` does this.
2. Run `pnpm --filter @obsidion/contracts pin:contracts <package...>`. It compiles exactly those packages, regenerates their TS wrappers, and rewrites their archives and `pins.json` entries. Omit the names to re-pin every package.
3. Review the class ids it prints, and the diff of `@obsidion/core/constants` for a circuit. Commit `packages/contracts/pinned/` and any changed constants.

Re-pinning unchanged output gives identical bytes, so a re-pin with no source change produces no diff.

## Aztec bumps

`pnpm bump` moves the PXE, the compiler and every aztec-nr tag. The pinned artifacts stay, with a notice for each, and the deployed class ids do not move. `pinned-contracts.mjs verify` must still pass with the new `@aztec-labs/stdlib`. A failure means the new version derives class ids differently, and the bump needs a migration decision.

A newer PXE runs older artifacts only while their oracle interface major version matches (`yarn-project/pxe/src/oracle_version.ts` in aztec-node). Check it on every bump. `6.1.0-nightly.20261028` keeps major 33 and derives the same class id for every pinned artifact.

A dependency bump meant to change a deployed contract's behavior, such as an aztec-nr fix, takes effect only after a re-pin.
