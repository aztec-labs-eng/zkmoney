---
title: Sandbox snapshots
---

# Sandbox snapshots

A sandbox snapshot is the local stack's chain after both deploys: anvil's state, the Aztec node's data directory, and the files the Oxide and Obsidion deploys write into the checkout. `sandbox-up.sh` saves one and starts from one. A restore skips the Oxide deploy, the Obsidion deploy and the wait for a fresh rollup.

## Save and restore

- `SANDBOX_SNAPSHOT_SAVE=<dir> pnpm sandbox:up` saves the snapshot after the deploys and the resolver's fee-juice funding, before any service starts. It stops the node and anvil, writes the snapshot, restarts both from it and continues the bring-up.
- `SANDBOX_SNAPSHOT_RESTORE=<dir> pnpm sandbox:up` needs a stopped sandbox. It starts anvil with `--load-state`, starts the node on the saved data directory, and skips both deploys.

A snapshot holds no service state. The services start on a restored chain as they do after a deploy, so the launcher registers a new mock enclave and the TEE attests again on every restore. Restore deletes the relayer's SQLite state and the resolver's data directories, because those describe a chain the restore rewound.

A snapshot is about 2 MB. The node keeps its stores in `${TMPDIR:-/tmp}/obsidion-sandbox-state`, outside the log directory that CI uploads. `pnpm sandbox:down --wipe` removes them.

## The node resume (rule exception)

`aztec start --local-network` deploys a new rollup on every start. Aztec 6.0.0 has no setting that skips the deploy and still accepts transactions:

- With p2p on, `createLocalNetwork` skips the deploy, but the node then rejects every transaction: "Cannot accept tx: node has no connected peers to propagate it" (`aztec-node/dest/aztec-node/server.js`, `#sendTx`).
- `aztec start --node --sequencer` gives the automine sequencer a plain `DateProvider`. The sequencer calls `setTime`, which only `TestDateProvider` has, and `allowUnsafeInboxCatchupCapacity` cannot be set from the environment.

`packages/tooling/sandbox-env/scripts/dev-env/resume-node.mjs` is therefore `createLocalNetwork` without the L1 deploy and the test-account setup. It calls upstream's `createAztecNode` from the pinned toolchain and copies only the config defaults `createLocalNetwork` sets. The node reopens its saved world state, so the genesis is not rebuilt.

After `--load-state`, anvil mines at wall-clock time, but the automine sequencer had moved L1 ahead of the wall clock. Proposals would then revert with `Rollup__SlotAlreadyInChain`. `sandbox-up.sh` sets anvil's next block timestamp to the later of the two before the node starts.

### Drift test

`packages/tooling/sandbox-env/test/native/resume-node.test.mjs` reads the pinned toolchain's `local-network.js`. It fails when upstream's config keys or defaults differ from `LOCAL_NETWORK_DEFAULTS`, and when `createLocalNetwork` stops deploying on every start. It runs in `pnpm --filter @obsidion/sandbox-env test:native`, which the web wallet E2E job runs.

### Upstream issue

Upstream gap: `aztec start --local-network` cannot resume on an existing rollup and data directory. The fix is a local-network option that skips `deployContractsToL1` and the test-account setup when the L1 registry address is given, with the data directory kept. An upstream change reaches this repository only through an Aztec version pin, so a fix there cannot unblock the snapshot within the current 6.0.0 pin. The copy covers that gap.

Status: the issue for aztec-node is not filed yet. File it with the text above and link it here before this exception merges.

### Removal

When an Aztec version with that option is pinned, start the node with it, delete `resume-node.mjs` and its test, and delete this section. Owner: the wallet team, at the Aztec version bump that ships the option.
