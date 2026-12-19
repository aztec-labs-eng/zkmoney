---
title: Pinned contract artifacts
---

# Pinned contract artifacts

The compiled artifacts of every Noir package the wallet builds are committed under `packages/contracts/pinned/`. Builds, `pnpm bootstrap`, CI and the deploy workflows extract them instead of compiling, so a deployed class id changes only when someone re-pins. An Aztec bump leaves them as they are.

## Which packages

`pins.json` lists them, and `pinnedContracts.test.ts` fails when a compilable package is missing. Circuits have no class id, so their entries record only a sha256. The verification keys of `golden_ticket` and `eligibility` stay in `@obsidion/core/constants`.

The deployed Oxide token keeps its local artifact and exact class identity. Its `retainedFrom` provenance records the source repository, commit, and package. Extract checks its bytes, and verify checks its class. Current source checks apply to active pins. `packages/oxide-build/scripts/oxide-pins.mjs` extracts Oxide's other pins, the three refund circuits and the passkey test account, into the vendor tree without a check.

The Broadcaster, name-notification test contract, and resolver circuit keep their reviewed artifact bytes. Existing wallet contracts and circuits use `contracts/libs/oxide-legacy`. Its provenance records the Oxide commit and each source hash. Active source checks cover that snapshot. The current Oxide client and new token classes use the updated vendor tree.

The legacy snapshot is an explicit exception to the upstream-boundary rule. [Oxide PR #1766](https://github.com/aztec-labs-eng/oxide/pull/1766) adds attested operations and changes the token class. An upstream change cannot preserve the existing wallet classes while their source dependencies follow that new token. The snapshot preserves their exact dependency sources. `pinnedContracts.test.ts` checks source hashes and retained provenance. The compatibility rebuild reproduced four contract classes and both circuit bytecodes before the source hashes changed.

Owners are @Cheetah0x and @Thunkar, the [existing owners of `contracts/libs`](../../.github/CODEOWNERS). Remove the snapshot after supported deployments no longer require legacy token, deposit, paylink, or notification classes, or legacy golden-ticket and resolver circuits. Replace those dependencies through a reviewed upstream interface before removal. PR #1766 remains an open draft landing dependency. The wallet must pin the landed revision and repeat compatibility checks before release.

The resolver circuit's pin also holds its EVM verification key, `vk`. The deployed Resolver module's verifier, `PinnedResolverVerifier.sol`, is generated from it, and the resolver proves with the pinned circuit.

CI compiles no Noir. Every CI job that sets up the Aztec toolchain puts `.github/scripts/noir-compile-guard.sh` in front of `aztec`, `aztec-nargo` and `nargo`, and the guard fails any compile. Re-pinning runs locally, where the guard is not installed.

## What is checked

Each `pins.json` entry records:

- `source`: a digest of the package's Noir source, its local path dependencies, the repository and directory of its git dependencies, and its compile flags.
- `aztecVersion` and `deps`: the Aztec version and git dependency tags it was built with.
- `sha256` and `classId` of each artifact.

Every extract checks `sha256` for all artifacts and `source` for active local pins. The retained token uses historical provenance instead of current source. Its class stays fixed. `pinned-contracts.mjs verify` recomputes every class id. A newer Aztec version or dependency tag only prints a notice. The package test and deploy workflows run verification.

## When a re-pin is needed

A build never re-pins by itself. It fails and names the fix:

- **"`<package>`: `<dir>` differs from the source it was pinned from".** You edited a pinned package's source, a local dependency of it or its compile flags. Revert the edit, or re-pin.
- **`pinnedContracts.test.ts` fails.** You added a Noir package. Pin it.
- **"vendor/oxide/noir-projects has no pinned-noir-artifacts.tar.gz and .json".** The submodule is at the wrong commit. Run `git submodule update vendor/oxide`. Do not re-pin.
- **"bytes differ from pins.json".** A committed archive changed without its entry. Restore `packages/contracts/pinned/` from git. Do not re-pin.

A dependency change, such as an aztec-nr fix, reaches a deployed artifact only after a re-pin.

## Re-pin

A contract re-pin deploys a new class: an account migration, an FPC redeploy, a new paylink escrow class or a new link-locator address. A circuit re-pin can change its verification key, and every contract that verifies the circuit must accept the new key. Decide that first.

1. Install the pinned Aztec toolchain. `pnpm bootstrap` does this, and `pin:contracts` compiles with it whatever `PATH` holds.
2. Run `pnpm --filter @obsidion/contracts pin:contracts <package...>`. It compiles only those packages, regenerates their TS wrappers, and rewrites their archives and `pins.json` entries. For `golden_ticket` and `eligibility` it also rewrites the key in `@obsidion/core/constants`. For `zkJWT`, first run `pnpm --filter @obsidion/contracts recompile:paylinks`, which rewrites its key, then pin `zkJWT paylink_email paylink_direct`.
3. Review the class ids it prints. Commit `packages/contracts/pinned/` and any changed constants.

The command refuses retained entries, including `oxide_token_contract`. It cannot replace their historical artifact. The script also supports `upstream` entries, although no current entry uses that mode.

The resolver circuit cannot be re-pinned this way. The compile writes no `vk`, so `pin:contracts resolver_circuit` fails instead of dropping it from the pin. A new resolver circuit needs a new `vk`, a new `PinnedResolverVerifier.sol` and a new Resolver module.

Re-pinning unchanged output gives identical bytes.

## Oxide re-pins

Oxide re-pins with its `noir-projects/pin.sh`, and a `vendor/oxide` bump brings the new pin here.

- **Token.** Keep the retained deployed token artifact. Resolve new token classes through a reviewed artifact catalog. A new deployment needs a separate deploy decision.
- **Refund circuit.** It is extracted without a check. A new verification key no longer matches the verifiers of deployed portals, so ask Oxide before you bump past it.
- **Test contract.** No action is needed.

## Aztec bumps

`pnpm bump` keeps every pin. `pinned-contracts.mjs verify` must still pass with the new `@aztec-labs/stdlib`. A failure means the new version derives class ids differently, and the bump needs a migration decision.

A newer PXE runs older artifacts only while their oracle interface major version matches (`yarn-project/pxe/src/oracle_version.ts` in aztec-node). Check it on every bump.
