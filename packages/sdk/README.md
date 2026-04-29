# @obsidion/sdk

## What belongs here

Direct contract interaction. Anything that calls
`contract.methods.doFunc()` against a deployed instance, models types
around on-chain values, drives account-contract interaction (entrypoints,
nullifiers, witness derivation), or deploys contracts. Re-exports from
`@obsidion/contracts` (and therefore `@obsidion/core`) for backward
compatibility.

**Calling an Aztec NODE is NOT contract interaction.** A `createAztecNodeClient`
+ `node.getBlockNumber()` call hits the node's RPC, not a contract. Code
that does only that and then runs business logic belongs in
`@obsidion/front-core`. The line is: contract method calls earn you
sdk; node RPC alone does not.

What does NOT belong here:

- Storage classes, HTTP services, in-memory aggregators, or any
  persistence-/orchestration-layer code → `@obsidion/front-core`.
- Mobile-only runtime adapters → `wallet-mobile/src/`.
- Noir source or codegen pipeline → `@obsidion/contracts`.

`NetworkStorage` is the one legitimate storage class in this package —
it's coupled to `createAztecNodeClient` and carries contract-version
assumptions in its config shape, so the placement is principled, not
historical drift.

See the root `CLAUDE.md` "Package Layering" section for the full rule
set, decision tree, and gotchas.

## Testing

### Run All Tests

```shell
AZTEC_VERSION=2.0.3 ./run-tests.sh
```

if exclude certain tests

```shell
AZTEC_VERSION=2.0.3 ./run-tests.sh --exclude-contract-service --exclude-zk-passport --use-local-artifacts
```

### Available Options

- `--exclude-contract-service`: Skip contract service tests (also skips testnet PXE)
- `--exclude-zk-passport`: Skip zkPassport tests
- `--use-local-artifacts`: Use local contract artifacts instead of remote ones
- `--use-remote-artifacts`: Use remote contract artifacts (default)

### Debugging Docker Issues

If you encounter Docker networking issues, run with verbose mode:

```shell
AZTEC_VERSION=2.0.3 ./run-tests.sh
```

### Run Individual Tests

```shell
pnpm test test/obsidion.test.ts
```

#### Run mulitple PXEs

run this in terminal 1

```shell
VERSION=2.0.3 aztec start --sandbox
```

run this in terminal 2

```shell
VERSION=2.0.3 aztec start --port 8081 --pxe --pxe.nodeUrl=http://host.docker.internal:8080/ --pxe.proverEnabled false
```
