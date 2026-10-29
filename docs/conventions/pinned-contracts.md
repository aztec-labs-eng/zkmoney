---
title: Pinned contract artifacts
---

# Pinned contract artifacts

The compiled artifacts of every Noir package the wallet builds are committed under `packages/contracts/pinned/`. Builds, `pnpm bootstrap`, CI and the deploy workflows extract them instead of compiling, so a deployed class id changes only when someone re-pins. An Aztec bump leaves them as they are.

## Which packages

`pins.json` lists them, and `pinnedContracts.test.ts` fails when a compilable package is missing. Circuits have no class id, so their entries record only a sha256. The verification keys of `golden_ticket` and `eligibility` stay in `@obsidion/core/constants`.

The Oxide token and broadcaster are `upstream` entries. They record the sha256 and class id of Oxide's pin, `vendor/oxide/noir-projects/pinned-noir-artifacts.tar.gz`, and the wallet keeps no copy. `packages/oxide-build/scripts/oxide-pins.mjs` extracts Oxide's other pins, the three refund circuits and two test contracts, into the vendor tree without a check.

A new Noir package must be pinned before CI passes, because CI compiles no Noir. Wherever CI sets up the Aztec toolchain, `.github/scripts/install-noir-compile-guard.sh` puts `noir-compile-guard.sh` in front of `aztec`, `aztec-nargo` and `nargo`. The guard fails every compile, and `build_contracts.sh` names the unpinned packages before it tries one. No CI step compiles Noir, the v5 source generation included: it builds from pins (`packages/generation-v5/README.md`). Re-pinning runs locally, where the guard is not installed.

## What is checked

Each `pins.json` entry records:

- `source`: a digest of the package's Noir source, its local path dependencies, the repository and directory of its git dependencies, and its compile flags.
- `aztecVersion` and `deps`: the Aztec version and git dependency tags it was built with.
- `sha256` and `classId` of each artifact.

Every extract checks `source` and `sha256`. A newer Aztec version or dependency tag only prints a notice. `pinned-contracts.mjs verify` recomputes every class id. The package test and the deploy workflows run it.

## When a re-pin is needed

A build never re-pins by itself. It fails and names the fix:

- **"`<package>`: `<dir>` differs from the source it was pinned from".** You edited a pinned package's source, a local dependency of it or its compile flags. Revert the edit, or re-pin.
- **`pinnedContracts.test.ts` fails.** You added a Noir package. Pin it.
- **"`<package>/<file>`: Oxide re-pinned it".** A `vendor/oxide` bump brought a new Oxide pin. See [Oxide re-pins](#oxide-re-pins).
- **"vendor/oxide/noir-projects has no pinned-noir-artifacts.tar.gz and .json".** The submodule is at the wrong commit. Run `git submodule update vendor/oxide`. Do not re-pin.
- **"bytes differ from pins.json".** A committed archive changed without its entry. Restore `packages/contracts/pinned/` from git. Do not re-pin.

A dependency change, such as an aztec-nr fix, reaches a deployed artifact only after a re-pin.

## Re-pin

A contract re-pin deploys a new class: an account migration, an FPC redeploy, a new paylink escrow class or a new link-locator address. A circuit re-pin can change its verification key, and every contract that verifies the circuit must accept the new key. Decide that first.

1. Put the pinned Aztec toolchain on `PATH`. `pnpm bootstrap` does this.
2. Run `pnpm --filter @obsidion/contracts pin:contracts <package...>`. It compiles only those packages, regenerates their TS wrappers, and rewrites their archives and `pins.json` entries. For `golden_ticket` and `eligibility` it also rewrites the key in `@obsidion/core/constants`.
3. Review the class ids it prints. Commit `packages/contracts/pinned/` and any changed constants.

For an `upstream` entry, the command compiles nothing and records Oxide's new pin. Run `pnpm codegen` afterwards.

Re-pinning unchanged output gives identical bytes.

## Oxide re-pins

Oxide re-pins with its `noir-projects/pin.sh`, and a `vendor/oxide` bump brings the new pin here.

- **Token or broadcaster.** The new artifact is a new class. Agree with Oxide whether to deploy it, then re-pin the entry and run `pnpm codegen`.
- **Refund circuit.** It is extracted without a check. A new verification key no longer matches the verifiers of deployed portals, so ask Oxide before you bump past it.
- **Test contract.** No action is needed.

## Aztec bumps

`pnpm bump` keeps every pin. `pinned-contracts.mjs verify` must still pass with the new `@aztec-labs/stdlib`. A failure means the new version derives class ids differently, and the bump needs a migration decision.

A newer PXE runs older artifacts only while their oracle interface major version matches (`yarn-project/pxe/src/oracle_version.ts` in aztec-node). Check it on every bump.
