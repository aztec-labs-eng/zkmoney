---
title: Metadata Migration
---

# Metadata migration

A metadata migration moves a registered account onto a new Oxide deployment: it writes the account's record to the destination's metadata registry and moves the account's funds off the retired source portal. The destination must publish `updateMetadataSIPAImplementation`, an optional manifest field, from a factory that serves it.

## Metadata update

The wallet derives the destination `UserRecord` from its own keys: destination address, stealth key and resolver operator. It never reads the old record, so the destination may hold an older record or none. The update commits to the destination record's current state and to the live registry, controller, rollup, NamePortal and FPC; if any of them changes before submission, the wallet prepares again.

The update executes when its update-metadata SIPA is funded and swept. Funding must exceed the SIPA's deposit fee plus the destination portal's funding cut, and the rest is deposited to the account. The SIPA's deposit and the metadata update execute in one public L1 transaction, so they are linkable.

The focused adapter tests exercise absent and existing destination state, signature digest binding, changes during signing, pre-broadcast state changes, missing factory support, installed passkey selection, and cancellation.

`prepareMigrationBootstrap` prepares one ClaimFPC transaction with an optional source refund operation, the metadata SIPA's event, and its deploy-and-sweep operation through the destination's deposit subsidy. It verifies that the recipient, metadata address, deposit secret and FPC agree, that the deposit subsidy would deploy the same SIPA, and checks the identity's on-chain subscription nullifier before using the bootstrap rail. An already subscribed account may use its registered rail instead. Preparing never submits a transaction.

Run `pnpm test:e2e:metadata-bootstrap` from `packages/front-core` against `aztec start --local-network`, after `pnpm build-contracts` and `pnpm build:test` in `packages/tooling/sandbox-env/oxide-relayer`. The fixture registers OxideAccount identities the way Oxide's own migration fixture does, verifies bootstrap/passkey metadata consent through ERC-1271, and submits the real ClaimFPC batch. Oxide's relayer, started through `runRelayer` in its own runtime, discovers both broadcast operations through the node and retains them across a restart in SQLite. The wallet never seeds that store or sends a payload to the relayer.

| L1 consent | Metadata bytes / tier | Refund calldata bytes / tier | Top-level calls | DA gas | L2 gas |
| --- | --- | --- | --- | --- | --- |
| Bootstrap | 932 / 2K | 9,988 / 16K | 3 | 1,504 | 699,549 |
| Installed passkey | 1,316 / 2K | 9,988 / 16K | 3 | 1,504 | 699,549 |

These local sandbox measurements fit the ClaimFPC caps of 16,000 DA and 2,250,000 L2 gas. The refund calldata carries representative proof-sized bytes; it is not an executable source refund proof. The fixture deploys its own ClaimFPC with the open (`BY_ANY`) policy that production rails use, so the batch is bounded by those gas caps, not by a list of calls. This fixture establishes transaction fit and persistent discovery, not refund settlement or the complete migration.
