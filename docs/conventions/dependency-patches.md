---
title: Local patches to dependencies
---

# Local patches to dependencies

The workspace patches five dependencies through pnpm (`pnpm.patchedDependencies` in the root
`package.json`, the diffs under `patches/`). Patching `@aztec-labs/*` is the exception the
[boundary rule (CLAUDE.md)](../../CLAUDE.md#workflow-rule-dont-copy-oxideaztec-logic-to-work-around-a-boundary)
allows only with a rationale, an upstream issue or fix, a test that fails when the patch stops
applying, and an owner who closes the gap. This page records each of them.

Every patch is keyed to one exact version. A version bump leaves the patch behind, and the tests
named below fail until it is redone or removed. Patches that exist for tests change nothing unless
a test-only switch is set, so the shipped wallet behaves as the unpatched package does.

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

### Simulated kernels for a light node

- **What**: with proving off and `PXE_SIMULATED_KERNELS` (Node) or `__PXE_SIMULATED_KERNELS` (a
  page) set, the PXE takes the kernels' outputs from its simulator instead of running the kernel
  circuits, and still makes the checks only the kernels make: gas against limits, a static call's
  side effects, key validation requests and a fee payer. In the same mode the simulator takes the
  transaction's expiration as the kernels do, the minimum over every call.
- **Why**: the SDK's light node and the web wallet's in-process E2E world check no proofs, and the
  kernel circuits are most of a transaction's CPU time. Without this a chain suite or an E2E test
  spends minutes proving.
- **Gate**: off unless one of the two switches is set; the light node's vitest config and the E2E
  world set them.
- **Test**: every SDK light-node suite and every web wallet E2E test runs with the switch, and
  `test/paylink/email/failures.sandbox.test.ts` covers the expiration rule.
- **Upstream**: an issue asking for a PXE option that takes simulated kernel outputs when proving
  is off.
- **Owner and removal**: the in-process test world's owner. Drop the hunks when the PXE has the
  option.

## `@aztec-labs/kv-store@6.0.0`

- **What**: with `__KV_SKIP_VALUE_HASH` set, the OPFS store's map, singleton and array rows skip
  hashing their value. The hash column only keeps those rows unique under the
  `(container, key, hash)` index, which their slot already does (an array element writes its slot
  instead). The multi-map, which looks rows up by value hash, is unchanged.
- **Why**: `ohash` walks the whole value in JavaScript, which takes seconds for a contract artifact
  and dominates an E2E test's onboarding.
- **Gate**: off unless the page sets the switch; the E2E world's init script does.
- **Test**: the web wallet E2E tests, whose onboarding times out without it on a loaded host.
- **Upstream**: an issue proposing the same change for every store, since the column carries
  nothing for these row kinds.
- **Owner and removal**: the in-process test world's owner. Drop it when kv-store stops hashing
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
  ea1d55e202e6 on branch-3.53), not yet released. An issue asks Aztec to rebuild sqlite3mc-wasm on
  a SQLite release with the fix.
- **Owner and removal**: drop it when the pinned `@aztec-labs/sqlite3mc-wasm` is built on a SQLite
  release that includes those check-ins.

## `@ethereumjs/vm@10.1.3`

Outside the boundary rule, recorded here so every patch is in one place.

- **What**: EIP-3607 (refuse a transaction whose sender has code) skips the senders
  `vm.contractSendersAllowed` names. `@obsidion/l1-sim` sets it to its impersonated accounts, as
  anvil exempts them, and to every caller for `eth_call`, as geth does.
- **Test**: `packages/sdk/test/services/passkeyRotation.sandbox.test.ts` and the other light-node
  suites that send from a contract account.
- **Removal**: drop it if `@ethereumjs/vm` gains an option for exempt senders.
