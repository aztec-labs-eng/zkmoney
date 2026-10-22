---
title: Web wallet refactor, slice 1
description: Activity, balance, notifications and the transfer-scan task on one store model; design, PR stack, measurement and the behavior changes to approve
status: Draft
---

# Slice 1: activity, balance, notifications, transfer scan

This is the first in-place slice of [the rewrite plan](./web-wallet-rewrite.md#10-in-place-refactor-path-recommended-2026-10-22). It is built from three code maps of `origin/next` at e6d8ee810c and a measured comparison of state libraries.

## What the maps found

**Activity rows and the event bus**

- `TransactionStorage` (1,499 LOC) is the only reason the activity feed has no owner. It is one JSON array with no primary key: a row is known by `queueId`, then `operationId`, then `txHash`, and paylink rows by their secret. Reads are async and go through a mutex. Four hooks re-load it on the `transactionsUpdated` event; every other domain store already sits on `RecordStorage`, with a sync `list()`.
- `TxLifecycleService` (1,064 LOC) never runs its poller in web: nothing calls `get(opts)`. `sponsoredPaylink.ts` uses five of its methods as a facade over row writes.
- Unused in web, or never effective there:
  - `TransactionTracker`, whose queue has no listeners, and `findQueueItem`, which never matches;
  - `PendingTxStore`, since the SDK's in-memory store is the one in use;
  - `useTransactions`, `usePendingTx` and `useStorage`;
  - `accountUpdated`, which nothing listens to;
  - about 450 LOC of `TransactionStorage` methods.
- Paylink failures are never saved: `completeTransaction(…, error)` drops the error.

**Stored error text**

- What a row's stored `error` string carries is one bit: "interrupted" or not. `failureReason` already re-derives the copy from it.
- `FAILURE_PATTERNS` (analytics) only reads live throws. **Slice 1 needs no backend coordination.**

**Balance and float math**

- The Home balance goes bigint → float (`useAsset.ts:433`) → `toFixed(2)` (`useBalance.ts:16`). `MigrationDetectionMount.tsx:680` parses that 2-dp string back.
- The scanner stores `token.amount` as a float. `amountAtomic` is optional.
- Activity code parses domain facts back out of view strings: `direction` from `amount.startsWith("+")`, and pending from `statusLabel === "Pending"`.

**Activity and notifications**

- The activity merge has no key-based dedupe. It relies on seven separate exclusion rules spread over `useActivityEntries`, `BridgeActivityFeed` and `requestRows`.
- `paymentsChat` (contact detail) diverges from those rules.
- Notifications are five producers, plus ad hoc writers, that persist English text. `upsert` uses text equality as its change key.
- A dropped send gets two bell entries, one from operations and one from reorg.

**The transfer scan**

- `TransferScannerMount` holds a `navigator.locks` leader election that the single-tab wallet doesn't need.
- It also owns the request reconciler, the withdrawal rescan, the Savings lookup and coordinator construction.

## Design

### Primitives (front-core `src/engine/`, about 600 LOC total)

**Stores** (`store.ts`, ~110 LOC)

- `createStore<T>(initial)` returns a writer handle plus a `ReadonlyStore<T>` that has only `get()` and `subscribe()`.
- `batch(fn)`; `derived(stores, fn, equals?)`, cached so it is a valid `useSyncExternalStore` snapshot.
- `transact(fn) = kv.batch(() => batch(fn))`: a write that spans two stores is one sqlite transaction and one notification.
- Only `ReadonlyStore` is exported, which enforces one writer per domain. This is option A from the comparison: 0.7 KB, and it measured best. zustand covers neither cross-store derive nor batching. Signals would add implicit dependency tracking; they can be swapped in behind `ReadonlyStore` later if the activity graph gets deep.

**Collections** (`collection.ts`, ~200 LOC)

- Built over a sync `KvStore` interface. `walletStorage` implements it in web; tests and xmtp-bot use an in-memory mirror.
- One key per record: `acct/<storageId>/<name>/<id>`.
- `{ version, kind: "authoritative" | "cache", codec, migrate }`, with the version kept in `meta/<name>`. Migrations run once at open, inside one transaction.
- Writes compare by record identity, so only changed records are written.
- One bigint/hex codec.

**Errors** (`errors.ts`, ~80 LOC)

- `ErrorCode` covers this slice's codes: `tx.interrupted`, `tx.dropped`, `tx.failed`, `claim.windowClosed`, `fee.sponsor*`, `unknown`.
- A record stores `failure: { code, detail? }`. `detail` is debug text and is never rendered.

**Copy** (`*.copy.json` files plus a ~60 LOC generator)

- `Foo.copy.json` is the file people edit. The generator emits `Foo.copy.ts` from it (`as const`), and components import the `.ts`.
- This keeps the JSON the source while avoiding the unclear question of whether TS reads a `.d.ts` beside a `.json` import.
- `fmt(copy.key, vars)` infers the `{placeholders}` from the literal types, so a missing variable is a type error.
- `typecheck` fails if the generated files are stale.
- Strings move verbatim.

**Clock** (`clock.ts`, ~20 LOC)

- One store ticking wall time, and chain time where it is read. Views pass `now` into selectors from it.
- It replaces the `setNow(Date.now())` intervals in the slice's area.

**View hook** (web `lib/useStore.ts`, ~25 LOC): `useStore(store, select, equals?)`.

**Lint**

- One criterion for all migrated code: `@obsidion/lint-config` holds the ESLint rules and runs the repo's Prettier as a rule, so one `eslint` run enforces both. It applies only to migrated paths, listed in each package's `eslint.config.mjs` and growing slice by slice.
- The CI planner runs only `build`/`test`/`typecheck`, so `eslint` runs inside each package's `typecheck` script. `scripts/ci-plan.mjs` is not touched.
- Rules:
  - `react/jsx-no-literals`;
  - no `.catch(() => {})`;
  - no `vi.mock` of `@obsidion/*` or `src/` modules;
  - no direct `walletStorage`/`localStorage` access outside platform storage.

### Domain stores

| Store | Replaces | Holds |
|---|---|---|
| `activity` (authoritative collection) | `TransactionStorage`, `TxLifecycleService` facade, `TransactionTracker`, `transactionFactories` | One row per id: `operationId` for rows started on this device, txHash for scanned rows, with an in-memory txHash index. `amountAtomic` is required, `failure` holds a code, the domain fields are unchanged. Methods are the writes the map found live: insertPending, setHash, patchLink, settle, fail, remove, upsertScanned, backfillMemo, plus the reorg patches. **`insertPending` and `setHash` return a promise that resolves only after the commit is durable (`commitTransaction`),** so the submit boundary still holds: the hash is durable before `aztecNode.sendTx`. Every other write commits in the background |
| `requests` | `RequestStorage` (async) | User actions only: created, declined, cancelled, remindedAt. `fulfilled` is derived (see behavior change 2) |
| `balances` | `BalanceStorage` + `useAsset`/`useBalance` projection | `{scope, token, atomic, anchor, readAt}`, with the never-older-anchor guard kept |
| `sync` (in memory, ships in PR 1) | `bootPriority`'s listener plumbing and `useSyncCatchingUp` | Stages, catch-up and deposit progress. The `BOOT_ORDER` table stays as data. In PR 1 it is a thin store over `bootPriority`, so `selectHome` can use it in PR 3. The `syncCatchUpChanged` writers in `sipaClaims` and `withdrawalRescan` stay on `GlobalEventEmitter` until the deposit and withdraw slices |
| `notificationState` (authoritative) | `AppNotificationStore` text | `{id, firstSeenAt, readAt?, dismissedAt?}` |
| `notificationEvents` (authoritative) | ad hoc writers, reorg outcomes | Facts that can't be derived from records: reorg outcome, contact added, claim reversed, migration needs-you |

### Selectors (pure, node-tested; `now`, identity and refund-in-flight passed in explicitly)

- `selectActivityItems`: typed items with every exclusion applied in one place, keyed, sorted, with `direction` and `pending` taken from record fields. No JSX.
- `selectHome`: main and savings as bigint, arriving, known, syncing, progress, incoming requests, and the head of the feed.
- `selectActivity(filter)`, `selectRequests`, and `selectContactChat`. The chat now uses the same item set, which removes `paymentsChat`'s divergences.
- `selectNotifications`: derived entries plus events, joined with `notificationState`.

### Views

- `ActivityDetailHost` owns modal state and router deep links once. Home, Activity and Requests each render rows from one selector.
- `useActivityEntries`, `useContactActivity`, the `ContactDetailScreen` loader, `useNonContactRequests`' loaders and `useNotificationList` are deleted.

### Transfer scan as the first runtime task

- **Runtime** (front-core `src/engine/runtime.ts`, ~250 LOC): stage gating from `sync`, visible/hidden cadence, single-flight with rerun-if-woken, persisted backoff, and an `AbortSignal` on lock.
- **`transferScan` task:** the coordinator and scanner unchanged inside, with the leader lock removed. It keeps:
  - balance-before-ingest per chunk;
  - the `notes`/`history` signals and the catch-up flag;
  - cursor and joined persistence;
  - settling `refresh()` callers that arrived before start;
  - the Savings `alsoRead` read.
- The request reconciler is deleted, since `fulfilled` is derived. The withdrawal rescan and the Savings lookup become two more tasks.
- `TransferScannerMount` is deleted.

## Behavior changes to approve

1. **The bell baseline becomes `firstSeenAt`, with today's 24 h window kept.** A derived entry rings only if its record settled at most 24 h before the entry was first seen. Older entries are stored as already dismissed, which is what the receive producer does for history before `joined` today. This replaces the per-session `baselineMs` and the `joined` check with one rule for every entry kind. The change: bridge and paylink terminal entries that settled while the app was closed now ring on next open, within the 24 h window. Today they ring only if they settle during the session. PR 5 must run the journeys that read the bell: `payments/paylink.spec` (cancel + reclaim expects "Paylink recovered"), `bridge/withdraw` and `onboarding-claim`.
2. **Request fulfillment is derived, not persisted.** A request reads fulfilled while a matching receive or non-failed send exists. This removes the stays-`pending`-forever case from ULT-876 (`withoutAnsweredRequests`), and the reconciler with it.
3. **A dropped send rings once.** The operation entry stands; `reorg:failed:<hash>` is suppressed when an operation covers that hash.
4. **Paylink failures are saved.** A failed paylink row shows its failure, coded. Today the error is dropped.
5. **Legacy rows without `amountAtomic` are converted once from the stored float,** at token decimals. Display is unchanged, and the precision loss is the one that already exists.

6. **The first boot after PR 2 ships replays activity history once.** Its cursors reset, so the activity skeleton holds about as long as a fresh device's history stage. The balance is unaffected. This is the price of not migrating rows the chain can rebuild.

The copy is verbatim, and the e2e assertions don't change.

## Migration and rollback

- Migrate only what the chain can't give back (see the preamble's rule).
  - Rows the scanner and the paylink rescan rebuild are not migrated. Instead, the scan cursors reset and the next boot replays them, at the cost of one fresh-device replay.
  - Only local-only rows and fields carry over: pending, failed, interrupted and cancelled rows, an outgoing row's `toTag`, `refundKind`, `isMigrated`, and claim/refund rows written before their hash existed.
- At open, `activity` reads those from the legacy `obsidion_transactions` blob once. Each row gets its id (`operationId` → `queueId` → `txHash` → a synthetic id), and its error string becomes a code: the five interrupted sentences map to `tx.interrupted`, anything else to `tx.failed` with the text kept as `detail`.
- `requests` and `notificationState` are migrated the same way. `AppNotificationStore` entries become `{id, firstSeenAt: timestampMs, readAt, dismissedAt}`.
- Legacy keys stay one release, so a rollback reads them as they were. They are deleted in the next release.
- `sourceFrozenEscrows` keeps its legacy-format reader, because it reads other rollups' databases.
- `seedDemo` writes the new format.

## PR stack (each one green on unit tests and the touched e2e journeys)

1. **Primitives, the `sync` and `clock` stores, lint ratchet, copy generator, `scripts/slice-loc.mjs` with the frozen baseline, and dead-code removal** of `useTransactions`, `usePendingTx`, `useStorage`, `PendingTxStore` and `accountUpdated`. Also:
   - rewrite the CLAUDE.md layering section (engine vs view, the `wallet-engine` direction, the test policy);
   - the first commit moves the three refactor docs (rewrite plan, this doc, the agent preamble) from the main checkout into the branch.
2. **`activity` store and migration.**
   - Delete `TransactionStorage`, `TxLifecycleService`, `TransactionTracker` and `transactionFactories`.
   - `sponsoredPaylink` and `contactPay` write through the store, and `OperationsMount` joins on `operationId`.
   - xmtp-bot gets a node `KvStore`: a sync mirror over its existing `FileStorageAdapter` file, persistent across restarts, because `hasTxHash` is how it skips work it already did.
3. **`balances` + `selectHome`.** Delete `useAsset`/`useBalance` and the float path. The 7 consumers move to bigint.
4. **`requests` store and the activity selectors.** Add `ActivityDetailHost`. Delete the triple hook, the duplicate loaders and the request reconciler.
5. **Notifications.** Delete the producers' text persistence and `AppNotificationStore`'s text and upsert logic.
6. **Runtime + `transferScan` task.** Delete `TransferScannerMount` and the leader lock.
7. **Measurement report** against the §10 criteria.

## Measurement

- **The baseline is frozen in `scripts/slice-loc.mjs` before any code changes.**
  - It enumerates every file the slice deletes or converts: the 27 files in §10 (9,463 LOC), plus `transactionFactories`, `useStorage`, `pending-tx/*`, `RequestStorage`, `requestFulfillmentReconciler`, the `useNotificationList` part of `NotificationsPanel.tsx`, and the duplicate loaders in `useContactActivity`, `ContactDetailScreen` and `useNonContactRequests`.
  - "After" is what remains of those files, plus every new file: primitives, runtime, stores, selectors, `ActivityDetailHost`, copy JSON and generated copy.
- **Test baseline:** the test files that import a baseline file, counted by the same script.
- **Fail thresholds:** net source loss under 40%, or test loss under 70%.
- `GlobalEventEmitter` survives slice 1, holding only `paylinkClaimed*` and `syncCatchUpChanged`. The deposit, withdraw and paylink slices remove those.
- **Projection, from the maps:** about −5k source (−53%), estimated against the 27-file baseline; the script gives the real figure. Without the notifications PR it would be about −3.6k (−38%) and the slice would fail, so PR 5 is load-bearing.
- **Timing:** boot-to-operational time is checked with the existing measuring recipe, on the staging build, before and after.
