---
title: Pinned contract artifacts
---

# Pinned contract artifacts

The compiled artifacts of every Noir package the wallet builds are committed under `packages/contracts/pinned/`. Builds, `pnpm bootstrap`, CI and the deploy workflows extract them instead of compiling, so a deployed class id changes only when someone re-pins. An Aztec bump leaves them as they are.

## Which packages

`pins.json` lists them, and `pinnedContracts.test.ts` fails when a compilable package is missing. Circuits have no class id, so their entries record only a sha256. The verification keys of `golden_ticket` and `eligibility` stay in `@obsidion/core/constants`.

Oxide pins its own packages in one archive, `vendor/oxide/noir-projects/pinned-noir-artifacts.tar.gz`, with a manifest of each file's sha256 in `pinned-noir-artifacts.json` (its `noir-projects/pin.sh`). Its CI checks that pin against its source. The two Oxide contracts the wallet bundles, the token and the broadcaster, are `upstream` entries in `pins.json`: they name the Oxide package and record only each artifact's sha256 and class id, and the wallet keeps no copy. `packages/oxide-build/scripts/oxide-pins.mjs` reads the archive, checks each file against Oxide's manifest, and copies the other Oxide pins into the vendor tree's `target/`, where Oxide's build reads them: `build-oxide-tee.mjs` extracts the three refund circuits, and `sandbox-up.sh` and CI extract the passkey and name-notification test contracts.

A new Noir package must be pinned before CI passes. `.github/scripts/noir-cache.mjs` still caches any unpinned package a branch adds, and the CI contract job installs the Aztec toolchain only when it has something to compile.

## What is checked

Each `pins.json` entry records:

- `source`: a digest of the package's Noir source, its local path dependencies, the repository and directory of its git dependencies, and its compile flags.
- `aztecVersion` and `deps`: the Aztec version and git dependency tags it was built with.
- `sha256` and `classId` of each artifact.

Every extract checks `source` and `sha256`, so a build fails when a pinned package's own sources moved without a re-pin. An `upstream` entry has no `source`, `aztecVersion` or `deps`. A `vendor/oxide` bump in which Oxide re-pinned the package fails its `sha256` check. When the tree names a newer Aztec version or dependency tag than a pin was built with, the extract prints a notice and keeps the pinned artifact. The canonical `@obsidion/contracts` test and the deploy workflows also recompute every class id (`pinned-contracts.mjs verify`).

## When a re-pin is needed

A build never re-pins by itself. It fails and names the fix:

- **"`<package>`: `<dir>` differs from the source it was pinned from".** You edited a pinned package's source, a local dependency of it or its compile flags. Revert the edit, or re-pin.
- **`pinnedContracts.test.ts` fails.** You added a Noir package. Pin it.
- **"bytes differ from pins.json".** A committed archive changed without its entry. Restore `packages/contracts/pinned/` from git. Do not re-pin.

- **Oxide re-pinned the token or the broadcaster**, and you bumped `vendor/oxide` past that re-pin. The build fails with "`<package>/<file>`: Oxide re-pinned it". See [Oxide re-pins](#oxide-re-pins).

A failure that says "bytes differ from pins.json" means a committed archive changed without its entry. Restore `packages/contracts/pinned/` from git. Do not re-pin to make it pass.

## Re-pin

A contract re-pin deploys a new class: an account migration, an FPC redeploy, a new paylink escrow class or a new link-locator address. A circuit re-pin can change its verification key, and every contract that verifies the circuit must accept the new key. Decide that first.

1. Put the pinned Aztec toolchain on `PATH`. `pnpm bootstrap` does this.
2. Run `pnpm --filter @obsidion/contracts pin:contracts <package...>`. It compiles only those packages, regenerates their TS wrappers, and rewrites their archives and `pins.json` entries. For `golden_ticket` and `eligibility` it also rewrites the key in `@obsidion/core/constants`.
3. Review the class ids it prints. Commit `packages/contracts/pinned/` and any changed constants.

For an `upstream` entry, the same command compiles nothing: it records the sha256 and class id of Oxide's pin after a `vendor/oxide` bump. Run `pnpm codegen` afterwards to regenerate its TS wrapper.

Re-pinning unchanged output gives identical bytes, so a re-pin with no source change produces no diff.

## Oxide re-pins

Oxide re-pins a package when its build output changes, with `noir-projects/pin.sh`. A `vendor/oxide` bump then brings the new pin into this repository:

- **Token or broadcaster.** The build fails with "Oxide re-pinned it". The new artifact is a new class, so agree with Oxide whether to deploy it first. Then run `pnpm --filter @obsidion/contracts pin:contracts <package>` and `pnpm codegen`, and commit `pins.json`.
- **Refund circuits and the two test contracts.** This repository records no sha256 for them and extracts whatever Oxide pins, so nothing fails here. A refund circuit whose verification key changed no longer matches the verifier of a portal already deployed, so ask Oxide before you bump past such a re-pin.

A failure that says "vendor/oxide/noir-projects has no pinned-noir-artifacts.tar.gz and .json" means the vendor tree has no pin at all, for example a submodule at the wrong commit. Run `git submodule update vendor/oxide`. Do not re-pin.

## Aztec bumps

`pnpm bump` keeps every pin. `pinned-contracts.mjs verify` must still pass with the new `@aztec-labs/stdlib`. A failure means the new version derives class ids differently, and the bump needs a migration decision.

A newer PXE runs older artifacts only while their oracle interface major version matches (`yarn-project/pxe/src/oracle_version.ts` in aztec-node). Check it on every bump.
