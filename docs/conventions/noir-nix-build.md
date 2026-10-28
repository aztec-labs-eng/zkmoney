---
title: Compiling Noir contracts with Nix
---

# Compiling Noir contracts with Nix

`ENABLE_NIX=1 pnpm build-contracts` compiles every Noir package, contracts and circuits, with Nix, in Docker, instead of with the host's `aztec compile` and `aztec-nargo compile`. A package whose inputs Nix has already built on this machine is reused instead of compiled, and with `NIMBUS_CACHE` set so is one any machine pushed to that Nimbus cache. Codegen, the injectable-artifact transform, the circuits' verification-key pins and the copy into `packages/contracts/src/artifacts` run on the host as without the flag. Without the flag nothing changes, and `pnpm bootstrap` with it saves nothing to the per-package artifact cache that bootstraps without it restore from.

The code is `packages/contracts/nix/`; `packages/contracts/scripts/build_contracts.sh` routes packages to it.

## Where it runs

Only where `ENABLE_NIX=1` is set: development machines, such as Conductor cloud workspaces with the variable in their environment. CI and the staging and production deploy workflows compile on the host, so the artifacts they deploy never come from Nimbus. `build_contracts.sh` refuses `ENABLE_NIX=1` when `CI` or `GITHUB_ACTIONS` is set. Nothing else checks where artifacts came from: a deploy run by hand uses whatever that machine built or fetched, and anyone holding `NIMBUS_AUTH_TOKEN` can push to the cache, so deploy to testnet and mainnet from the workflows or from a build without `ENABLE_NIX`. The verification keys are the exception: the host pins Nix's key into tracked files that deploys ship, so a changed pin needs the same review as any other change; `eligibility.test.ts` and `goldenTicketOlderClass.test.ts` in `packages/sdk` check in CI that a proof from CI's own build of each circuit verifies against its pin.

## Which packages

Every package `build_contracts.sh` selects, in one `nix-build`, so the packages that miss every cache compile in parallel: the contracts (`type = "contract"`), the vendored oxide contracts included, and the circuits (`type = "bin"`: `eligibility`, `golden_ticket` and `zkJWT`). A circuit's `target/` also holds tracked `proof/` and `vk/` fixtures; `build.sh` writes only files directly in a package's `target/` and refuses a build holding any other, so the fixtures are never overwritten or deleted. A new package needs no change here; if it names a git dependency `lock.json` lacks, the build stops and says to run `update-lock.sh`. That check knows each locked clone's dependencies only from the parts of it the locked packages use, so a dependency named from another part, such as a new aztec-nr crate, instead fails nargo's clone in the sandbox; `update-lock.sh` fixes that too. Of `aztec-labs-eng/aztec-node`, where aztec-nr lives, and `AztecProtocol/aztec-packages`, which aztec-nr names, only `noir-projects/` is checked out (`sparseCheckout` in `lock.nix`), so a dependency elsewhere in either needs that list widened first.

## The cache key

Each package is one derivation, and Nix names its output after every input that decides the artifacts:

- the package's `Nargo.toml` and `src/**/*.nr`, and those of each local `path` dependency, transitively, read from the manifests at evaluation;
- each git dependency nargo clones, by content hash, with the git dependencies its own manifests name (`gitDeps` in `lock.json`);
- the toolchain: the nargo release and the pinned nixpkgs, and for a contract or a circuit whose verification key is pinned also Node and the npm packages `aztec-toolchain/package-lock.json` resolves, `@aztec-labs/aztec` and `@aztec-foundation/bb.js` among them;
- the `aztec compile` arguments, which `compile_args` in `packages/contracts/scripts/build_contracts.sh` decides for both paths;
- for a circuit whose verification key is pinned, `packages/sdk/scripts/generate-vk.mjs`.

bb's CRS is an input of those same packages too, but it never changes, so it adds the same store paths to each of their keys. `default.nix` pins it itself rather than reading `packages/tooling/sandbox-env/scripts/dev-env/bb-crs.manifest`, so editing that file leaves every key alone.

`target/`, codegen leftovers, other files in a package and the rest of the repository stay out, so a frontend change or another contract's change leaves a key alone. These are the per-package closures `.github/scripts/noir-cache.mjs` keys CI's artifact cache on, with the toolchain added by content rather than by version string.

Derivations are evaluated for `x86_64-linux` on every machine, and `docker.sh` runs the container as `linux/amd64`, so Linux and Apple Silicon machines share keys. On Apple Silicon a miss compiles under emulation.

## Parity with the host build

A contract's derivation runs the toolchain's own `aztec compile` from the npm release aztec-up installs, with the nargo release aztec-up installs (the same binary). Evaluation fails when the pins drift apart: nargo must be the version Aztec's `versions` file names for the release, `package-lock.json` must resolve the pinned `@aztec-labs/aztec`, and the root `update-versions` script must target it. The toolchain fetches are named after their versions, so a bump that misses a hash fails the fetch instead of reusing the previous release's download.

A circuit compiles with `nargo compile` and no arguments: in 6.0.0 `aztec-nargo` is a link to that same nargo binary, and the host runs it without arguments. For `eligibility` and `golden_ticket` Nix also derives the verification key, with `generate-vk.mjs --vk-out` and the toolchain's bb.js, and the host pins it with `generate-vk.mjs --vk` into `packages/core/src/constants/index.ts` and the circuit's `target/vk/vk`, as it pins the key it derives itself without the flag.

The artifacts equal the host's except `file_map[*].path`, each source file's absolute path, which starts with `/build/` here, and the host's leftover `target/*.json.bak` files, which nothing reads. For every contract the class id `@aztec-labs/stdlib` computes matches the host build's, and both verification keys are byte-identical to the host's.

## Docker

`build.sh` runs Nix in the `nixos/nix` image pinned by digest, with the repository mounted read-only. The container's `/nix` is the named volume `obsidion-nix-2.35.4`, which is this machine's store and so its local cache; `docker volume rm obsidion-nix-2.35.4` empties it.

The Nix sandbox needs namespaces only a privileged container gets, so the container runs with `--privileged`. In the sandbox a build has no network and sees only its declared inputs, so a dependency missing from `lock.json` fails the build instead of being cloned unnoticed. `DISABLE_NIX_SANDBOX=1` runs the container unprivileged and without the sandbox, with the store in its own volume, `obsidion-nix-2.35.4-unsandboxed`; such a build is never pushed, nor found by a sandboxed one.

## Nimbus

Setting `NIMBUS_CACHE` opts into that Nimbus cache, which `NIMBUS_ENDPOINT`, `NIMBUS_CACHE_PUBLIC_KEY` and `NIMBUS_AUTH_TOKEN` locate and open; the build stops if one of them is unset. Nix then also substitutes from that cache, checking signatures against the public key, and the build pushes the package outputs this machine compiled. Outputs fetched from a cache, the toolchain and the dependencies are not pushed. `DISABLE_NIMBUS_PUSH=1` skips the push, and a failed push is a warning. The token reaches the container through the environment and Nix through a netrc file, never a command line. A miss is asked again on the next build rather than remembered, and a download that fails after a hit is compiled here instead. With `NIMBUS_CACHE` unset or empty the other three are ignored and never reach the container, so `NIMBUS_CACHE= ENABLE_NIX=1 pnpm build-contracts` skips Nimbus for one build.

The npm dependencies are one fetch because one fetch per tarball means ~1,100 store paths, so ~1,100 `.narinfo` lookups per substituter on every cold build, under which the Nimbus cache answered HTTP 520 or stalled.

Measured on an 8-core Linux VM with Aztec 6.0.0, `pnpm build-contracts` with `SKIP_CONTRACTS_DIST_REBUILD=1`, in seconds:

| Run | Whole build | Nix step |
| --- | --- | --- |
| Without `ENABLE_NIX` | 506 | — |
| Empty Nix volume, nothing in Nimbus: the toolchain built, all sixteen compiled and pushed | 182 | 158 |
| Empty Nix volume, all sixteen from Nimbus | 58 | 28 |
| All sixteen in the local store | 31 | 2 |

The rest runs on the host: codegen and the transform, about 2.5 s a contract, and the two verification-key pins, about 0.1 s each. `CODEGEN_JOBS=<n>` above 1 finishes up to n contracts in the background while the next package compiles; with 4, which `pnpm bootstrap` sets, this part takes about 12 s on the same VM. On an empty volume Docker first copies the image's `/nix` into it, about 10 s of the Nix step.

## Updating

- New git dependency: `packages/contracts/nix/update-lock.sh <package dir>...` with the packages that name it. Existing entries keep their hashes.
- Aztec bump: set `aztecVersion`, `noirVersion` and the `versions` and noir hashes in `default.nix`, then run `import-toolchain.sh <version>`, which copies into `aztec-toolchain/` the `package.json` and `package-lock.json` aztec-up installs the release from and adds the integrity hashes that lock omits for Aztec's own packages (`fetchNpmDeps` needs one per tarball), then empty `gitDeps` in `lock.json`, so entries only the previous release named drop out, and run `update-lock.sh` with every package, which refreshes `aztecToolchainNpmDeps` too.
