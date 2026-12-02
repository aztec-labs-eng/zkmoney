---
title: Local patches to dependencies
---

# Local patches to dependencies

The workspace patches six dependencies through pnpm (`pnpm.patchedDependencies` in the root
`package.json`, the diffs under `patches/`). Patching `@aztec-labs/*` is the exception the
[boundary rule (CLAUDE.md)](../../CLAUDE.md#workflow-rule-dont-copy-oxideaztec-logic-to-work-around-a-boundary)
allows only with a rationale, an upstream issue or fix, a test that fails when the patch stops
applying, and an owner who closes the gap. This page records each of them.

Every patch is keyed to one exact version. A version bump leaves the patch behind, and the tests
named below fail until it is redone or removed. Patches that exist for tests change nothing unless
a test-only switch is set or proving is off, so the shipped wallet, which proves, behaves as the
unpatched package does. The PXE's expiration rule and the two performance fixes, the PXE start and
the contract class cache, are the exceptions, as their sections say.

## `@aztec-labs/aztec@6.0.0`

The deployment planner (`planDeployment`) has a page of its own:
[Aztec deploy-plan patch](./aztec-deploy-plan-patch.md).

## `@aztec-labs/pxe@6.0.0`

### Self-sends are only sends to the sender itself

- **What**: `PrivateExecutionOracle` treats an unconstrained delivery as a self-send only when the
  recipient is the sender. Unpatched, a send to any other account in the same PXE counts as one.
- **Why**: a high-priority fix that cannot wait for the next PXE release (#3212).
- **Upstream**: [aztec-node#602](https://github.com/aztec-labs-eng/aztec-node/pull/602).
- **Removal**: drop the hunk when the pinned PXE release includes #602.

### Kernelless proving when proving is off

- **What**: with proving off (`proverEnabled` false, from the PXE config or the node's
  `realProofs`), `#proveTx` proves kernelless. The kernels' outputs come from the simulator, as
  `#simulateTx` takes them with `skipKernels`, and the proof is the random one the kernel prover
  returns with fake proofs. The PXE still makes the checks only the kernels make: gas against
  limits, a static call's side effects, key validation requests and a fee payer. The simulator also
  takes a transaction's expiration as the private kernels do: the minimum over every call, 0
  included (`private_kernel_batch_validator.nr`). Unpatched, it skips a call's 0.
- **Why**: proving off means no proof is checked, so the kernel circuits' witness generation is
  most of a transaction's CPU time for nothing. A chain suite or an E2E test would spend minutes on
  it.
- **Gate**: `proverEnabled`. Every production build proves: the web wallet proves unless
  `VITE_PROVER_ENABLED=false`, which only CI and E2E builds set, and the backend tools turn it off
  only on the sandbox network.
  The expiration rule has no gate: a production simulation takes it too, so a call that sets 0
  fails its simulation as the kernels would fail its proof.
- **Test**: every SDK light-node suite and every web wallet E2E test runs with proving off, and
  `test/paylink/email/failures.sandbox.test.ts` covers the expiration rule.
- **Upstream**: [aztec-node#661](https://github.com/aztec-labs-eng/aztec-node/issues/661), item 3.
- **Owner and removal**: nventuro, through the upstream issue. Drop the hunks when the PXE proves
  kernelless with proving off and its simulator takes the expiration as the kernels do.

### A start writes no contract class the store already holds

- **What**: `ContractStore.addContractArtifact` writes nothing for a class the store already holds; it only puts the artifact in its in-memory cache, as a second registration in the same session already does. `#registerProtocolContracts` passes the protocol contracts provider's precomputed class instead of computing it from the artifact again.
- **Why**: every PXE start registers the protocol and preloaded contracts again. Unpatched, each registration re-serializes the whole artifact and hashes it with `ohash` before writing it over the same row, and each protocol contract's class is computed again, a Poseidon2 hash per verification key. On a returning wallet's reload against testnet that was about 0.9 s of main-thread work before the PXE started.
- **Gate**: none; this is a performance fix and ships. A class id commits to the artifact's name, outputs and every function's selector, return type and bytecode, so a stored row under the same id differs at most in debug and layout metadata, and the first registration already wins within a session.
- **Test**: `packages/sdk/test/pxe/pxeStartPatch.test.ts`: a PXE start stores each protocol contract under the class the provider gives, and a reopened store takes a class it holds without writing.
- **Upstream**: not filed yet; it belongs with [aztec-node#661](https://github.com/aztec-labs-eng/aztec-node/issues/661) as a new item.
- **Owner and removal**: to be named when the upstream item is filed. Drop the hunks when the pinned PXE does both.

## `@aztec-labs/stdlib@6.0.0`

### A contract class is computed once per artifact

- **What**: `getContractClassFromArtifact` keeps each artifact's class, keyed on the artifact object, and hands every later call for that object the same one. A computation that fails is not kept.
- **Why**: the PXE's `registerContract`, `getContractInstanceFromInstantiationParams` and the wallet's own reads each compute the class of an artifact they are handed, and a wallet boot hands them the same few artifacts again and again: the account contract five times, the token five times, the broadcaster three times. Each computation hashes the artifact and every private function's verification key, 20 to 70 ms of main-thread work. On a returning wallet's reload against testnet that was about 0.57 s, about half of it before the first balance. The wallet loads each artifact once (`getHardcodedArtifact`), so the same object comes back to the cache.
- **Gate**: none; this is a performance fix and ships. An artifact is not changed after it is loaded, and every caller only reads the class it gets.
- **Test**: `packages/sdk/test/pxe/contractClassPatch.test.ts`: two calls for one artifact get the same class, and a copy of the artifact gets its own, equal one.
- **Upstream**: not filed yet; it belongs with [aztec-node#661](https://github.com/aztec-labs-eng/aztec-node/issues/661) as a new item.
- **Owner and removal**: to be named when the upstream item is filed. Drop the patch when the pinned stdlib keeps the class, or when its callers take a class they are given.

## `@aztec-labs/kv-store@6.0.0`

- **What**: with `__KV_SKIP_VALUE_HASH` set, the OPFS store's map, singleton and array rows skip
  hashing their value. The hash column only keeps those rows unique under the
  `(container, key, hash)` index, which their slot already does (an array element writes its slot
  instead). The multi-map, which looks rows up by value hash, is unchanged.
- **Why**: `ohash` walks the whole value in JavaScript, which takes seconds for a contract artifact
  and dominates an E2E test's onboarding.
- **Gate**: off unless the page sets the switch; the E2E world's init script does. Every web wallet build but an E2E one (`VITE_E2E_WALLET_HOOK`) replaces the switch with `false` (`define` in `vite.config.ts`), so no other bundle can turn it on.
- **Test**: the web wallet E2E tests, whose onboarding times out without it on a loaded host.
- **Upstream**: [aztec-node#661](https://github.com/aztec-labs-eng/aztec-node/issues/661), item 2: the same change for every store, since the column carries
  nothing for these row kinds.
- **Owner and removal**: nventuro, through the upstream issue. Drop it when kv-store stops hashing
  these rows.

## `@aztec-labs/sqlite3mc-wasm@6.0.0`

- **What**: the OPFS SAH-pool VFS answers `xCheckReservedLock` with "not locked" instead of always
  "locked", so SQLite rolls back a hot journal left by a tab that died mid-transaction.
- **Why**: unpatched, such a database reads as malformed ("data damaged"), which the wallet
  reports as a corrupt store. The pool opens one connection per database, so "not locked" is
  correct.
- **Gate**: none; this is a product fix and ships.
- **Test**: the claim recovery E2E test (`e2e/onboarding/claim.spec.ts`) fails without it.
- **Upstream**: fixed in SQLite (forum post b2fbb61642; check-ins 9168a6f1be on trunk and
  ea1d55e202e6 on branch-3.53), not yet released. [aztec-node#661](https://github.com/aztec-labs-eng/aztec-node/issues/661), item 4, asks Aztec to rebuild
  sqlite3mc-wasm on a SQLite release with the fix.
- **Owner and removal**: nventuro, through the upstream issue. Drop it when the pinned `@aztec-labs/sqlite3mc-wasm` is built on a SQLite
  release that includes those check-ins.

## `@ethereumjs/vm@10.1.3`

Outside the boundary rule, recorded here so every patch is in one place.

- **What**: EIP-3607 (refuse a transaction whose sender has code) skips the senders
  `vm.contractSendersAllowed` names. `@obsidion/l1-sim` sets it to its impersonated accounts, as
  anvil exempts them, and to every caller for `eth_call`, as geth does.
- **Test**: `packages/sdk/test/services/passkeyRotation.sandbox.test.ts` and the other light-node
  suites that send from a contract account.
- **Removal**: drop it if `@ethereumjs/vm` gains an option for exempt senders.

## The E2E world's copy of an `@oxide/*` seam

Not a pnpm patch, but the same boundary rule applies, so it is recorded here too. Oxide took this seam in oxide#1460 and reverted it in oxide#1512: the enclave image is built from all of `oxide-lib-tee` and `tee-enclave`, so any change there moves its PCR0, and a new PCR0 needs a migration.

### The mock enclave's seeded, in-process start

- **What**: `packages/tooling/sandbox-env/scripts/e2e-world/enclave.ts` runs tee-enclave's worker pool behind keys derived from a seed, with no TCP server. It copies how tee-enclave's `createEnclaveKeyMaterial` and `startEnclave` build their key material and pool. The rest is the pinned tee-enclave's own code.
- **Why**: every world's enclave must have the keys the snapshot registered, and a world opens no port. The pinned enclave only generates fresh keys and only listens on TCP.
- **Test**: `packages/tooling/sandbox-env/test/e2eWorldEnclave.test.ts` holds the copy to the pinned tee-enclave: the same key-material shape, the same keys from a seed on every boot, and a request sealed to its key that tee-enclave's session opens across the worker clone.
- **Upstream**: none is possible without a PCR0 migration.
- **Owner and removal**: ZKM-1807. Delete the copy when an enclave release that migrates PCR0 anyway takes the seed and the in-process start.

## Copies of `@aztec-labs/aztec.js@6.0.0` code

Not a patch, but the same boundary rule applies, so the copies are recorded here too.

- **What**: `packages/sdk/src/utils/waitForTx.ts` is aztec.js's `waitForTx`, and
  `waitForRegistrationMessage` in `packages/sdk/src/services/name/registrationMessage.ts` is its
  `waitForL1ToL2MessageReady` at the latest tip. Each copy waits between reads on the page's
  `Pace` (`@obsidion/core/cadence`) where aztec.js calls its own `sleep`, and marks the pace
  before each read, so a wake that comes during the read ends the wait after it. Everything else is
  aztec.js's: the options and their defaults, the order of the status checks, the grace for
  DROPPED receipts, and the errors. The receipt read decides whether a send is mined, dropped or
  reverted, so the copies must not drift.
- **Why**: a test world mines at once and wakes every poll when its chain moves. aztec.js's waits
  sleep on a timer that no wake reaches, so each wait would cost a full interval.
- **Test**: `packages/sdk/test/utils/waitParity.test.ts` runs each copy and the installed aztec.js
  over the same scripted node and fake clock: pending then mined, a status below the one asked
  for, DROPPED inside and past the grace, a revert, a timeout, no timeout, an interval and an
  initial delay. Each case must read at the same times and end the same way. It fails when a new
  aztec.js changes its waits. Its last suite covers the pace: a copy reads again after a wake that
  came while it read.
- **Upstream**: [aztec-node#661](https://github.com/aztec-labs-eng/aztec-node/issues/661), item 1.
- **Owner and removal**: nventuro, through the upstream issue. Delete both copies when the pinned
  aztec.js lets a caller supply the wait between reads, and pass the pace there.
