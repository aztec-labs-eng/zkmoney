---
title: Compiling Noir contracts with Nix
---

# Compiling Noir contracts with Nix

`NOIR_NIX=1 pnpm build-contracts` compiles the slowest Noir contracts with Nix, in Docker, instead of with the host's `aztec compile`. A package whose inputs Nix has already built, on this machine or on any machine that pushed to the Nimbus cache, is fetched instead of compiled. Codegen, the injectable-artifact transform and the copy into `packages/contracts/src/artifacts` run as for every other package. Without the flag nothing changes.

The code is `packages/contracts/nix/`; `scripts/build_contracts.sh` routes packages to it.

## Which contracts

`NIX_CONTRACTS` in `scripts/build_contracts.sh`: the four that dominate a cold build. Measured on an 8-core Linux VM, a cold `pnpm build-contracts` took 266 s, 258 s of it in the per-package loop:

| Package | Seconds | nargo compile | `nargo test --list-tests` | bb (transpile, VKs) | codegen and other |
| --- | --- | --- | --- | --- | --- |
| oxide_token_contract | 43.2 | 33.8 | 3.7 | 3.1 | 2.6 |
| claim_fpc | 28.9 | 18.8 | 4.9 | 2.7 | 2.5 |
| broadcaster_contract | 20.9 | 12.9 | 3.3 | 1.7 | 2.9 |
| test_token | 20.8 | 14.7 | 3.1 | 0.8 | 2.2 |
| the other twelve | 144.3 | 85.1 | 31.4 | 5.1 | 22.7 |

No other package takes more than 17 s. To route one more contract, add its directory name to `NIX_CONTRACTS`; if it names a git dependency `lock.json` lacks, the build stops and says to run `update-lock.sh`. Circuits (`aztec-nargo compile`) are not routed.

## The cache key

Each package is one derivation, and Nix names its output after every input that decides the artifacts:

- the package's `Nargo.toml` and `src/**/*.nr`, and those of each local `path` dependency, transitively, read from the manifests at evaluation;
- each git dependency nargo clones, by content hash, with the git dependencies its own manifests name (`gitDeps` in `lock.json`);
- the toolchain: the `@aztec/aztec` and `@aztec/bb.js` releases `aztec-toolchain/package-lock.json` resolves, fetched as one fixed-output derivation (`aztecToolchainNpmDeps`), the nargo release, Node and the pinned nixpkgs;
- the CRS bb derives verification keys from, as `scripts/dev-env/bb-crs.manifest` pins it;
- the `aztec compile` arguments, which `compile_args` in `scripts/build_contracts.sh` decides for both paths.

`target/`, codegen leftovers, other files in a package and the rest of the repository stay out, so a frontend change or another contract's change leaves a key alone. These are the per-package closures `.github/scripts/noir-cache.mjs` keys CI's artifact cache on, with the toolchain added by content rather than by version string.

Derivations are evaluated for `x86_64-linux` on every machine, and `docker.sh` runs the container as `linux/amd64`, so Linux and Apple Silicon machines share keys. On Apple Silicon a miss compiles under emulation.

## Parity with the host build

The derivation runs the toolchain's own `aztec compile` from the npm release aztec-up installs, with the nargo release aztec-up installs (the same binary). Evaluation fails when the pins drift apart: nargo must be the version Aztec's `versions` file names for the release, `package-lock.json` must resolve the pinned `@aztec/aztec`, and the root `update-versions` script must target it.

The artifacts equal the host's except `file_map[*].path`, each source file's absolute path, which starts with `/build/` here. For all four contracts the contract class ids computed by `@aztec/stdlib` match the host build's.

## Docker

`build.sh` runs Nix in the `nixos/nix` image pinned by digest, with the repository mounted read-only. The container's `/nix` is the named volume `obsidion-nix-2.35.4`, which is this machine's store and so its local cache; `docker volume rm obsidion-nix-2.35.4` empties it.

The Nix sandbox needs namespaces only a privileged container gets, so the container runs with `--privileged`. In the sandbox a build has no network and sees only its declared inputs, so a dependency missing from `lock.json` fails the build instead of being cloned unnoticed. `NOIR_NIX_SANDBOX=0` runs the container unprivileged and without the sandbox; such a build is never pushed.

## Nimbus

With `NIMBUS_ENDPOINT`, `NIMBUS_CACHE`, `NIMBUS_CACHE_PUBLIC_KEY` and `NIMBUS_AUTH_TOKEN` set, Nix also substitutes from that Nimbus cache, checking signatures against the public key, and the build pushes the contract outputs it used. The toolchain and dependencies are not pushed. `NOIR_NIX_PUSH=0` skips the push, and a failed push is a warning. The token reaches the container through the environment and Nix through a netrc file, never a command line. A miss is asked again on the next build rather than remembered.

The npm dependencies are one fetch because the Nimbus cache answered HTTP 520, or stalled, under the ~1,100 parallel lookups one fetch per tarball needs.

Measured for the four contracts on the same VM:

| Run | Seconds |
| --- | --- |
| Host `aztec compile`, cold | 114 |
| Nix, empty store and cache (builds the toolchain too) | 85 |
| Nix, empty store, Nimbus hit | 22 |
| Nix, local store hit | 1 |
| `NOIR_NIX=1 pnpm build-contracts`, local hit, against 266 for the plain build | 158 |

## Updating

- New git dependency, or a new package routed to Nix: `packages/contracts/nix/update-lock.sh <package dir>...`. Existing entries keep their hashes.
- Aztec bump: set `aztecVersion`, `noirVersion` and the `versions` and nargo hashes in `default.nix`, run `npm install --package-lock-only --ignore-scripts` in `aztec-toolchain/`, then `update-lock.sh` with the routed packages, which refreshes `aztecToolchainNpmDeps` too.
