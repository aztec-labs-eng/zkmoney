---
title: Web wallet refactor, slice 2
description: Withdrawals as a session-owned persistent store and most session mocks removed, and the withdrawal tracker's move onto the runtime, with the v5 to v6 migration untouched
status: Draft
---

# Web wallet refactor, slice 2: withdrawals

Slice 2 of the in-place refactor ([web-wallet-rewrite.md §10](./web-wallet-rewrite.md#10-in-place-refactor-path-recommended-2026-10-22)). Withdrawals become a persistent store that the session owns, and the non-migration session-mocking test suites go. Every pattern used in layers 2–3 exists after slice 1. Layer 4, the withdrawal tracker on the runtime, waits on the decisions listed under it.

## Goal

Remove code that mixes the old and new patterns, without touching the v5 to v6 migration. The migration is live: every change here keeps it working unchanged.

## Scope

| Layer | Deletes | Builds |
|---|---|---|
| 1. Plan | — | This document. |
| 2. Withdrawal store | `WithdrawalStorage` (class, `WithdrawalStorage.get`, `onUpdated`, `onListChanged`), the `withdrawalRecords` adapter in `feedSources.ts`, its §12 debt row | `createWithdrawals({ kv })` in `front-core/src/engine`: a `persistentStore` of `WithdrawalRecord` with one `withdrawalTransition(record, event)`. The methods that change a record today (`patch`, `markMined`, `demote`, `reviveDroppedBurn`, `setBurnDroppedAt`, `failInterruptedSubmissions`, `migrateExecutors`) become events. The session opens it as `session.withdrawals`, in the namespace the records live in today, a visitor's too. `WithdrawalTrackingService` keeps running where it runs today and reads and writes through the new store. `probeAccountResiduals.test.ts` opens a real session. |
| 3. Session mocks | The `vi.mock` of `platform/session` in `contactPayNote`, `mobileShell`, `paylinkInfoModal`, `requestContactPicker`, `requestDetailModal` and `unsavedContact` | Those suites open a real session with `openSession` / `closeSession`. The §12 row narrows to the four migration suites (`createWebMetadataMigrationSession`, `migrationDetectionMount`, `migrationScanBudget`, `sourceFrozenEscrows`), which convert with the generations slice. |
| 4. Withdrawal tracking task | `WithdrawalTrackingService` and its listener fan-out | A runtime task that moves each record through its phases with transition events. Open: see below. |

## Out of scope: the migration

These stay as they are until the migration window closes and the generations slice (§10, item 6) takes them:

- old-version withdrawals, upgrades, pending registrations and Savings moves, with their `legacyRecords` adapters. Savings moves carry the v5 exit marks (`frozenExitRun`, `oldVersionWithdrawals`, `noteRefundedSavingsMoves`);
- `MigrationDetectionMount`, `oldVersionBalance`, `createWebMetadataMigration`, `generation-v5`;
- SIPA deposits: slice 3, planned with the registration owner.

A layer changes a module under `features/migration/` or `core/migration/` only to pass it the new store in place of `WithdrawalStorage`. Its logic, and the tests of its logic, do not change.

## Migration rules

1. **Other databases are read in their own format.** `importHistoricActivity` reads the withdrawals of other rollups' databases, which older builds wrote as the `KEY_WITHDRAWALS` blob. One decoder reads that blob, and both the store's open-time migration and the importer call it. A test decodes a fixture blob written in that format.
2. **The store migrates at open, forward only, in one transaction.** A withdrawal can be funds in flight, so the migration carries every record; it never resets to empty. The migration leaves the `KEY_WITHDRAWALS` blob in place and never rewrites it; it is deleted one release later. A rollback to the previous build reads it.
3. **A rollback loses no funds.** A withdrawal created after the upgrade is missing from the blob a rolled-back build reads. A test shows that `rescanWithdrawals` rebuilds such a record from the chain.
4. **The migration probe reads the same count.** `probeAccountResiduals` reports `pendingWithdrawals` from the new store, and its assertions do not change.
5. **Stored meaning does not change.** Withdrawal records keep their stored `error` text; moving them to `failure: { code }` is a §12 row.

## Gates

A layer merges when all of these hold:

- the e2e journeys `migration/detection`, `bridge` and `savings` pass with unchanged assertions;
- `oldVersionWithdrawals.test.ts`, `oldVersionSelfRefund.test.ts`, `zkMoneyExit.test.ts`, `historicActivityImport.test.ts` and `probeAccountResiduals.test.ts` pass with unchanged assertions. Their setup may build the new store, as it already builds `createActivity`, or open a real session;
- new tests mock no workspace module;
- the PR reports the LOC change for source and tests (`scripts/slice-loc.mjs`, given this slice's base).

## Order and base

The layers stack on slice 1 (`gj/refactor-7-session`), one branch and one commit each, `gj/refactor-s2-1-plan` onward. Once slice 1 merges, the stack rebases onto `next`.

## Open: the withdrawal tracker on the runtime

The tracker does three things the runtime in `useWalletRuntime` cannot do yet:

- **It keeps running while the tab is hidden**, at a third of its pace, so a burned exit keeps advancing. The runtime pauses a periodic task while hidden.
- **It runs for visitors.** Paylink exits and registration burns arm withdrawals before sign-in. `useWalletRuntime` runs only after unlock.
- **Flows wake it**: `checkAgain`, the reorg monitor, the Savings rescan. The runtime's handle lives inside one React effect.

All three are answered by the session owning its runtime, which the `useAsset` token-service debt row needs too.

The `AccountStorage` and `TokenStorage` change counters (`writes = memoryStore(0)`) go with the session-owned runtime too: their readers have no route to the session, and they resolve their namespace per call.
