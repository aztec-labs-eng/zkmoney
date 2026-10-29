---
title: ci3 build and test
---

# ci3 build and test

[ci3](https://github.com/aztec-labs-eng/ci3) is Aztec's shell-based build and test system. The repository consumes it as the `ci3` submodule, the same way aztec-node does. It runs one whole CI pass on one machine: make builds the workspace packages in dependency order, and ci3's test engine runs each package's tests in parallel as soon as that package's build closure is built. GitHub Actions stays the required CI. ci3 runs beside it.

## Package targets come from the pnpm graph

`./bootstrap.sh` writes `.ci3/Makefile` and `.ci3/graph.json` from the workspace on every run (`packages/tooling/ci-planner/ci3-makefile.mjs`). Nothing in the Makefile is written by hand, so the pnpm manifests stay the only package graph ([package-graph.md](conventions/package-graph.md)).

- `build-<package>` depends on the build targets of the package's workspace dependencies and devDependencies, and runs the package's `build` script.
- `test-<package>` depends on `build-<package>` and emits the package's canonical `test` and `typecheck` scripts as ci3 test commands. A `typecheck` identical to the build is not emitted, which is the planner's rule.
- The `fast` goal builds and tests what the planner selects for `CI3_BASE` (`pnpm ci:plan --base`). Without a base, and in `full`, every package is built and tested.

A package can declare extra inputs, extra outputs and a test timeout in its `package.json`. Outputs are repository-relative paths or globs:

```json
"ci3": { "inputs": ["^vendor/oxide$"], "outputs": ["vendor/oxide/dist"], "timeout": "900s" }
```

## Build cache

With `CI3_BUILD_CACHE=1`, each package build is keyed by a content hash of the package, its workspace dependency closure, the root manifests, the CI image and the build and test scripts in `ci3-local/`. A hit extracts the package's outputs instead of building. The outputs are `dist/`, `*.tsbuildinfo` and the paths the package declares, never other ignored files such as `.env` files. Contract artifacts and Oxide's forge output are one more artifact, keyed by the Noir sources and the Oxide pin. `scripts/bootstrap-worktree.sh none` fills them.

ci3 stores artifacts in S3 when the machine has AWS credentials. `CACHE_LOCAL_DIR=<dir>` adds a local cache. Without AWS credentials, ci3's `cache_upload` stops before it writes the local cache, so a developer machine without AWS uses the local cache only through `ci-docker`, which runs in ci3's instance-profile mode. The S3 bucket is ci3's `aztec-ci-artifacts`. The ci3 owners decide whether this repository uses it or a separate bucket.

## Hard timeouts

- A ci3 run (`ci-fast`, `ci-full`): `CI3_RUN_TIMEOUT`, default 45 minutes.
- A package build: `BUILD_TIMEOUT`, default 900 seconds.
- A test command: `TIMEOUT` from `graph.json`, default 600 seconds. ci3 warns about tests over 300 seconds.

The first failing test stops the run (`NO_FAIL_FAST=1` turns this off). Without Redis, ci3 keeps no test logs, so `bootstrap.sh` prints a failing test's log.

## Sandbox groups

A sandbox group is one command that brings up a sandbox and tests against it. `ci3-local/sandbox_group <name> <command>` runs it in a privileged container from the CI image, so several groups run at once on one machine:

- The container has its own network namespace and publishes no ports. Every sandbox port (8080, 8545, 8083, 5060 and the others) is private to the group.
- The checkout is an overlay on the built checkout, at the same absolute path. The group's writes (`.env.sandbox` files, manifests, PXE stores, Oxide builds) go to its own upper directory. The checkout itself is mounted read-only.
- The group runs its own dockerd, so `docker compose up` in `pnpm sandbox:up` starts its datastores inside the group. The outer daemon's `postgres:16-alpine` and `redis:7-alpine` images are copied in instead of pulled.
- The group has its own PID namespace, so the sandbox scripts' `pkill` and port kills stay inside it.

With `CI3_SANDBOX=1`, a ci3 run adds the four SDK sandbox shards (`ci3-local/sdk_sandbox_shard`) as test commands, one group each, when the plan selects the SDK sandbox suite. `ci-docker` then mounts the Docker socket and clones into a work directory on the host, so the groups can mount the clone. The GitHub sandbox jobs stay as they are.

## Run it locally

```sh
git submodule update --init ci3 vendor/oxide
./bootstrap.sh ci-docker ci-full
```

`ci-docker` builds the CI image from `ci3-local/Dockerfile` (Node, pnpm, Foundry and the pinned Aztec toolchain), clones `HEAD` into a container and runs the command there. Commit your changes first, because the clone takes only committed files. Useful variables:

```sh
CACHE_LOCAL_DIR=$HOME/.cache/obsidion-ci3/cache CI3_BUILD_CACHE=1 \
  CI3_DOCKER_ARGS="--cpus=8 --memory=32g" ./bootstrap.sh ci-docker ci-full
```

`./bootstrap.sh test_cmds` prints the test commands without running them.

## Run it on a ci3 build instance

`.github/workflows/ci3.yml` runs `./ci.sh fast` on pull requests, or `fast` or `full` by hand, when the repository variable `CI3_ENABLED` is `true`. It is not a required check. `ci.sh` starts a ci3 EC2 build instance through ci3's `bootstrap_ec2`, which runs `./bootstrap.sh ci-ec2 <mode>` in ci3's devbox container. `ci-ec2` fetches the Oxide submodule with `OXIDE_SUBMODULE_PAT`, then runs `ci-docker ci-<mode>` with the build cache on. A pull request's `fast` run selects packages from the diff against its base branch, and fails open to every package when the shallow clone has no merge base.

The workflow needs these before it can run:

- The AWS role, instance profile and security group, as the variables `CI3_AWS_OIDC_ROLE_ARN`, `CI3_INSTANCE_PROFILE_NAME` and `CI3_SECURITY_GROUP_ID`.
- A way to pass `OXIDE_SUBMODULE_PAT` to the build instance. `bootstrap_ec2` forwards a fixed list of variables into the devbox, and the token is not on it.
- A registry copy of the CI image. Without one, each build instance builds `ci3-local/Dockerfile` before the run.
- A ci3 fix: `bootstrap_ec2` reads `CURRENT_VERSION` under `set -u`, and ci3 sets it only from `.release-please-manifest.json`, which this repository does not have.
