---
title: Web wallet rewrite
description: Ground-up analysis of web-wallet, front-core and passkey-web, and a phased plan for a rewrite around one storage, state, task and error model with first-class generations
status: Draft
---

# Web wallet rewrite: analysis and plan

Written 2026-10-22. Nothing here is decided; §9 lists the open decisions.

Where this plan differs from the [wallet guidelines](../conventions/wallet-architecture.md), the guidelines win. §3, §4, §10 and §12 follow them, because every refactor slice reads those sections.

## 1. Scope and the headline number

The rewrite covers `packages/web-wallet`, `packages/front-core` and `packages/passkey-web`. `packages/sdk`, `contracts`, `core` and `config-client` stay as dependencies: the sdk has nine consumers besides the wallet, so it is trimmed at the edges, not rewritten.

| | Source LOC | Test LOC |
|---|---|---|
| web-wallet | 85.4k | 111k unit + 6.1k e2e |
| front-core | 40.1k | 52k |
| passkey-web | 6.1k | 12.7k |
| **Total** | **131.6k** | **~182k** |

The whole thing is ~314k lines, and 58% of it is tests.

**Is 70% realistic?**

- **Source alone, same product surface:** about 55–60% less (131.6k → 55–60k). The savings come from plumbing, which collapses 65–75%. Domain logic (SIPA, withdrawals, registration, frozen refunds, passkey device matrix) only shrinks 30–45%, because the protocol requires its recovery paths.
- **Source with the feature cuts in §9:** about 63–67% less (→ 44–50k).
- **Source plus tests:** about 75–80% less (314k → 65–80k). Tests drop ~90% (182k → 15–20k), because 45% of web-wallet test LOC mirrors mocks and 27% is per-file mock scaffolding.

So 70% holds for total code. On source alone it needs feature cuts.

## 2. What is wrong today

Each finding below maps to one of your rewrite goals.

### 2.1 Persistence: one good kernel, three namespacing schemes, 25 hand-rolled stores

- **The kernel is right.** `web-wallet/src/platform/storage/walletStorage.ts` gives one OPFS sqlite DB per rollup, an in-memory mirror, sync reads, ordered commits, `batch`, `flush` and a page-exit flush.
- **Three layers sit on top of it:**
  - An async `IStorageAdapter` (`WebStorageAdapter.ts`) wraps the sync mirror.
  - Each of ~25 store classes keeps its own parsed copy, load promise, write chain and listener set.
  - Every mutation writes the whole collection back as one JSON blob. `TransactionStorage.withSerializedTransactions` re-parses and re-saves the full history on every patch.
- **Three namespacing schemes share one DB:**
  - adapter keys prefixed `obsidion.<storageId>.`;
  - `GLOBAL_KEYS` with a `scope` field inside each record (`OperationStore`, `BroadcastLedger`);
  - ~17 feature files that write raw `webwallet.*` keys straight to `walletStorage`. These are per-rollup but not per-account.
  Cursors embed network, endpoint and account in the key string, inconsistently (`TransferEventScanner.ts:84` has no endpoint scope).
- **Boilerplate:** 30 `getInstance` singletons, 12 `resetForTests`, ~39 ad-hoc `JSON.parse` shape checks, and bigint-as-string by per-field convention.
- **Dead weight:**
  - cross-tab locks and `IStorageAdapter.watch/subscribe`, which web never implements, so `ContactStorage.ts:349` and others subscribe to nothing;
  - `PendingTxStore`, which nothing in web wires;
  - legacy migrations made unreachable by #2107 ("start every browser fresh").

### 2.2 In-memory state: no owner per domain value

- **Domain state lives in singletons, not in React.** There are 14 contexts, but they mostly carry services. State is reached through 217 `X.get(` calls, `getPendingStore()` ×54, 86 module-level `let`s and 58 static singletons. `getConfig()` is called 191 times.
- **The activity feed has no in-memory owner.**
  - Five readers each re-load the transaction blob into their own `useState`.
  - `useActivityEntries` (1,552 LOC, ~21 `useState`, 9 effects, returns JSX) is instantiated three times, by Home, Activity and Requests. Each instance re-subscribes to every source.
- **The Home balance takes a lossy round trip:** bigint → float `.toFixed(2)` → string → bigint (`useBalance.ts:17`, `HomeScreen.tsx:274`). It also depends on the activity hook being mounted.
- **Pending transaction status has five owners:** `TransactionTracker`, `TxLifecycleService`, `PendingTxStore`, `OperationStore`, and rows patched into `TransactionStorage`.
- **Notifications are derived state that gets persisted, along with its English text.** Five producers (~2k LOC) diff domain stores into `AppNotificationStore`.
- **Subscription plumbing is everywhere:**
  - 30 hand-rolled `new Set<…>()` listener sets;
  - about 10 different names for "subscribe";
  - two `eventemitter3` channels;
  - 113 `useSyncExternalStore` calls, each paired by hand;
  - 46 effects with hand-rolled `let cancelled` guards.
- **The commit log is a list of divergence fixes.** About 40 subjects read "one X" (#1542, #1943, #2000, #2294, #2532, #2708, #2718). Each is a late patch for a missing owner.

### 2.3 Background work: ~20 jobs, 11 single-flight flags, 11 backoffs, 4 PXE serialization points

- **Jobs run inside React.** Eight null-rendering `*Mount` components, `SipaDepositsMount` and the `setInterval` in `SavingsProvider` all live as long as their route gate, not as long as the session.
- **The same plumbing is written again and again:**
  - 146 `setTimeout`/`setInterval` sites;
  - ~11 exponential backoffs;
  - 4+ timeout wrappers;
  - ~11 single-flight or serial gates;
  - three scheduler shapes;
  - 8 `visibilitychange` listeners.
- **The PXE is one FIFO with no priority**, and local proving is hard single-flight (`ObsidionWallet.ts:685`). Ordering across the four gates that touch it (`provingGate`, `BroadcastScheduler.runExclusive`, `gateway.serial`, the sync coordinator) is enforced only by a comment in `bootPriority.ts`.
- **`bootPriority.BOOT_ORDER` is the right idea, in the wrong place.** It is a table of stage gates that each reader has to remember to call, instead of a runtime that owns the readers.
- **Dead or redundant code:**
  - `TxLifecycleService`'s 1 Hz poll (1,064 LOC). In web, only the paylink row facade in `sponsoredPaylink.ts` uses this service.
  - `useTransactions` and `usePendingTx`, which have no callers.
  - `navigator.locks` leader election in `TransferScannerMount` and `XmtpMount`, which a single-tab wallet doesn't need.

### 2.4 Generations: eight overlapping models, none explicit

- **Eight separate notions of "generation"** overlap:
  - the compiled-in `GENERATIONS` (`core/src/constants/index.ts:722`), which ships testnet portals in mainnet builds;
  - `stack: "v4" | "v5"`, whose v4 branches never run;
  - `CONTRACT_SERVICE_VERSION`;
  - profile path prefixes;
  - Oxide `migrationSources`/`retiredRollupSources`, discovered twice;
  - the class-id→sha256 artifact catalog;
  - `IdentityGeneration`;
  - on `feat/v6`, `SourceGenerationModule` with the pinned `generation-v5` bundle.
- **PXE store naming has three schemes.**
- **Generation is global state.** `setActiveGenerationNode` and `registerGenerationArtifact` exist because a generation is never a value passed to services.
- **One manifest field picks the migration flow.** `MigrationDetectionMount.tsx` (1,057 LOC) branches on `metadataFlow` ~20 times.
- **The generic abstraction failed.** It was built before a real second generation existed and died unused (#2403 deleted 901 lines).
- **Already right, and must be kept:**
  - the content-addressed artifact catalog, which checks both sha256 and recomputed class id;
  - `feat/v6`'s plain-data-only bundle boundary.

### 2.5 Errors: 954 catch sites, ~20 mappers, copy used as data

- **Discarded errors:** 954 catch sites, about 44% of which throw the error away (156 `.catch(() => {})`-style, 260 unbound `catch {`).
- **No codes:** 88 `Error` subclasses, none with a code. 121 `instanceof` checks and 18 places that sniff the message text.
- **About 20 separate error-to-copy mappers:** `describeBootError`, `passkeyErrorMessage`, `friendlyError`, `sponsorshipErrorCopy`, `failureReason`, `refusalFor` ×2 and more.
- **Copy is used as a storage format.** `TransactionStorage.ts:135-153` classifies stored rows with `INTERRUPTED_TEXTS.has(tx.error)`, and 30 record types hold `error: string`. Editing a sentence reclassifies old records.
- **Analytics depends on message wording.** `lib/analytics.ts:548` (`FAILURE_PATTERNS`) derives telemetry codes by regex over `error.message`.
- **One passkey refusal is spread over five tables**, all keyed on `error.name` strings.
- **Raw `err.message` reaches the screen** at 17 `setError` sites.
- **The only error boundary** is at the root (`main.tsx:27`), and it shows `error.message` in red monospace.

### 2.6 Copy: ~69% inline in components

- **Copy lives mostly in component files.** About 3.2k prose strings in total: 727 JSX text nodes, 535 UI props and 915 other literals in `.tsx`.
- **Only about 9.5% sits in the 14 copy modules.**
- **front-core (layer 4) holds 226 strings**, including notification titles frozen into stored records at mint time.
- **No lint config exists in the repo** (Prettier only), so nothing enforces the style rules. "Exit money" and "Send money" in `HomeScreen.tsx:72,80` break the "funds" rule.
- **A non-engineer cannot safely edit copy.** A sentence may sit in JSX, a ternary, an error constructor, a storage constant or a passkey-web table. Some sentences are also identifiers (§2.5).

### 2.7 Tests: 1.28× the source, mostly mock mirrors, slow because of jsdom

- **What the web-wallet unit suite is made of:**
  - 49% of test LOC sits in files with 5+ `vi.mock` (1,402 mocks in total);
  - 40% both renders React and mocks 5+ modules;
  - 27% is per-file hoisted mock scaffolding;
  - an estimated 45% mirrors mocks, 10–15% pins copy (384 literal-sentence assertions), and ~30% is behavior worth keeping.
- **The other packages are healthier:**
  - front-core is ~75% behavior tests;
  - passkey-web has zero mocks but enumerates cases (`webAlphaAuthService` test is 3,852 lines).
- **CI cost (run 39451745580, ~23 min wall):**
  - web vitest takes 291 s wall, most of it collecting module graphs under jsdom (1,149 s cumulative collect vs 463 s of tests);
  - the e2e ordinary and expiry groups take ~20 min each.
- **Tests churn with every fix:** 73% of `fix` commits since June edited unit tests. Test churn is 0.83× source churn.
- **Real regressions were caught by real-chain e2e:** #2708, #2737, the withdraw to-the-wei check, the fresh-device nonce, and the ACVM init race. The mocked React suites show up in fix commits only as "updated alongside".
- **Some suites gate nothing:** `test/browser/*.mjs`, `test:qr`, `test:scan-qr` and `scripts/ui-capture` (~11k) aren't in any workflow.
- **The 13 onboarding e2e suites (~900 s) are one journey split by passkey and tag variants.**

### 2.8 Architecture: gateways, giant screens, a layer that buys nothing

- **front-core has one real consumer** (web-wallet, plus `cli/xmtp-bot` and a CI graph node). Every concern ends up as a front-core module plus a web "gateway" singleton that binds config, storage and the PXE to it.
- **The gateways have become god-modules:**
  - `sipaGateway.ts` (1.8k, 25 exports): address pool, nonces, L1 reads, derivation, broadcast publishing;
  - `sponsoredPaylink.ts` (1.75k, 33 exports);
  - `oxideOnboarding.ts` (1.4k);
  - `withdrawGateway.ts` (674).
- **Giant screens hold domain logic:**
  - `OnboardingScreen.tsx` is one 2,900-line component with 39 `useState`, 38 `useRef` and ~900 lines of recovery logic inside the view;
  - `EnterAppScreen.tsx` holds the whole sign-in decision tree inline.
- **Real state machines are absent.** Steps are string unions plus flags, and `useReducer` appears in 3 files.
- **The sponsored-transaction sequence is copy-pasted.** "operation → building → claim sponsor context → proving → send → submitting → save row" appears in savings, withdraw, paylink ×2, contact pay and claim-to-L1. Its stage type is defined 4 times.
- **Formatting is duplicated:** 7 address shorteners, 52 inline `formatUnits` calls and 16 `toFixed(2)` calls.
- **Dead code is under 1.5%.** Deleting it alone buys almost nothing; the savings are structural.

## 3. Lessons that must survive the rewrite

These are the things that cost real time to learn. Several of them are not visible in the code.

**Platform**

- **One tab owns the wallet.** The exclusive OPFS lock plus `ActiveTabGate` guarantee this. Design for one writer: no cross-tab locks, no leader election, no storage events.
- **No IndexedDB for the PXE.** Its cursors died with `TransactionInactiveError` under WASM main-thread load. Probe OPFS first and fall back to memory; map Safari's "invalid state" error to busy. Use as few OPFS DBs as possible, because each one is a lock.
- **Scope storage by rollup** (#1971), and the PXE also by custom-node digest.
- **The storage namespace comes from the MSK** (`storageIdFromSecret`), so it is stable across rollups.
- **The MSK cache is a convenience.** Install it only after it re-derives and matches the expected values.
- **Writes that gate an irreversible step must be awaited.** One example is the deposit address's "shown" stamp plus the pool→slot move, committed together before the address renders (#2032).

**Operations and the submit boundary (ULT-876, ULT-1081)**

- **Keep one durable operation record per user transaction:** `local → sent → settled/failed`.
- **The only way into `sent` is the tx hash being saved before the node accepts the transaction.** Ambiguity means "the transaction exists".
- **Boot reconciles hashes before it fails anything.**
- **Fix reload and resume bugs in the operation layer, never per store.**
- **Check every flow against the three goals:**
  1. show when the tab cannot be closed, without blocking;
  2. show when it can;
  3. let the user leave after submit and pick up again on reload.
- **Broadcasts check `landed()` before every attempt and never give up.**

**SIPA pipeline (#2718–#2729, `docs/bridge/sipa-pipeline.md`)**

- **Every flavor is one subject:** SIPA address plus commitment.
- **Request budget per tick is fixed:** 3 `getLogs` and 1 Multicall3 (`aggregate3`) whatever the SIPA count, with up to 500 topics per filter.
- **Claim inputs come from the `Deposit` log itself**, so no receipt is read.
- **A `Deposit` is attributed to the SIPA that sent tokens in the same transaction**, never by commitment alone, because commitments collide across a name's registrations. A deposit no tracked SIPA sent is adopted as a stray via one receipt read.
- **One cursor per portal**, with a 128-block reorg overlap. It advances only after every strict write lands, and the head is read once per pass with no cache.
- **Backfill each record once from the deployment start.** A failed window leaves `rescanFrom` on the affected SIPAs only.
- **Keep work off the PXE:** run one batched nullifier read before any claim, claim serially, then do one balance refresh. A record reads `claimed` only once the balance holds it.
- **Nothing expires on chain, so every SIPA is observed forever.** Bound the work with cursors, not with expiry.
- **Benchmark to hold:** fresh device 9.5 s / 235 RPC → 1.3 s / 60 RPC; a steady pass is 3 HTTP requests.

**Withdrawals and the reorg fence**

- **One pass carries a record through every phase the chain allows** (#2711), stepping 4 records at a time and rerunning if asked mid-pass.
- **Every patch carries `reorgEpoch`**; stale forward writes are fenced.
- **`delayed` is derived, not stored.**
- **Only receipt evidence fails a mined burn.**

**Boot**

- **The target is an operational app** (balance settled, history loaded), not first paint.
- **Read the balance first** (#2131): show the early figure marked "Syncing deposits", with a shimmer.
- **Stages run in order:** notes → deposits → settled → history → restore. Every wait is bounded, so a stalled sync cannot starve the others.
- **The transfer scan's cursor never passes the PXE anchor**, and only the first chunk syncs, because each sync wipes note discovery.

**Recovery and privacy**

- **Anything a fresh device needs must be recoverable from the master secret plus chain data.** This is why address-derived contact tagging is held (L2BEAT follow-up).
- **Migrate only what the chain can't give back.**
  - Rebuildable, so a new schema version migrates it to empty and the scan refills it: history, balances, SIPA observations, withdrawals, cursors.
  - Carried forward by its store's migration: operations, broadcast ledger, pending registration, hand-out stamps, upgrade approvals, contacts, requests, notifications, preferences.

**Generations** (§4.2)

- **"Current" comes from the chain and the registry**, never from a date in code or the manifest's status.
- **Migration records store their coordinates and verify them on every pass.**
- **A probe that throws means "unknown", never "none".**
- **Only primitive data crosses into another generation's code.**
- **Refuse stub refund circuits in production.**

**Product**

- **Copy decisions come from humans, and QA'd copy wins over small gains.**
- **The wording for an undone transaction is "reverted".**
- **Background work lives in the notification area.** Follow the mockups and add no new surfaces.
- **One transaction runs at a time.** A transaction queue was declined.

## 4. Target architecture

### 4.1 Packages

Keep `core`, `contracts`, `sdk`, `config-client` and `passkey-web` (its tests trimmed). The wallet's own code splits into the engine, the features and the views, as the [wallet guidelines](../conventions/wallet-architecture.md#the-engine) describe:

- **The engine, in `front-core`.** No React, no DOM, no copy, no display formatting.
  - Contents: storage kernel, store primitive, task runtime, error codes, generation registry, session, and every domain pipeline.
  - It runs and is tested in plain node.
  - It is consumed by `wallet-features`, `web-wallet`, `cli/xmtp-bot` and the CI graph node.
- **The features, in `wallet-features`.** Each feature's screen flows, view-model selectors, hooks, copy files and tasks, which the web wallet and the mobile app share: whatever combines the engine's building blocks, however many features use it. It is `.ts` only and is tested in plain node too.
- **`web-wallet`.** Platform adapters (OPFS, WebAuthn, XMTP client) and React views. Nothing else.

This turns the layer rule from "shared front-end library" (which nothing shares) into "engine, features and views". That split is what lets ~90% of tests run without jsdom.

Gateways disappear. Domain services take a `Session` (§4.6) as an argument, instead of importing singletons and `getConfig()`.

Before porting anything under `front-core/src/oxide`, check which parts are generic Oxide client logic. Those parts go upstream per the CLAUDE.md rule; only the wallet-specific parts move into the engine.

### 4.2 Generations

Done last, in its own slice (§10).

- **A generation is an Aztec runtime** (version plus pinned bundle). It holds rollups, and a rollup holds deployments, one per asset: an Oxide portal, its contracts and frozen artifacts. Store and PXE database names derive from the rollup (and the node, for a custom one).
- **A transition is per portal pair,** source portal to destination portal: DAI goes to Main, sUSDS to Savings. Each account also has one identity step (L1 record update plus FPC bootstrap) that its funds transitions wait on. An account with nothing to move still runs it.
- **"Current" is four answers, never a date in code.** From the chain: is this portal frozen, is this account's L1 record stale, which runtime does this node need. From the registry: the scheduled freeze time, so the old app stops writing before L1 freezes.
- **Generations come from a registry agreed with Oxide, pinned by sha256.** It allows transitions published after a release (a destination turns its migration on later).
- **Each generation has its own account address.** The session holds one address per generation, and sign-in checks each against its own derivation.
- **Only the canonical generation carries funds.** Retired ones open on demand, to read and to prove refunds.
- **Artifacts resolve by class id and sha256.**
- **A generation on another Aztec version runs in its pinned bundle.** Only primitive data crosses, with calls both ways: signing calls back to the page, since WebAuthn does not run in workers. A worker per generation is the target, not yet proven (nested workers and OPFS on Safari).
- **A migration is a declared transition with one driver.** Funds arrive through the deposit pipeline.
- **Migration records store coordinates and verify them on every pass** (portal, recipient, asset). Sent operation bytes are stored: proofs are not deterministic, so a re-send must be byte-identical.
- **A retired generation's history rebuilds only with its own code,** from the master secret, the passkey public key and an archive node. Payment links no transfer announces and per-device approvals cannot be rebuilt.

```ts
const v5: Generation = {
  id: "mainnet-v5",
  runtime: { aztecVersion: "5.2.0", bundle: { url: ".../generation-v5.js", sha256: "…" } },
  rollups: [{
    version: 1n, address: "0x…", l1ChainId: 1, nodeUrls: ["https://…"],
    deployments: [
      { asset: "DAI",   portal: "0x…", artifacts: [{ name: "Token", classId: "0x…", sha256: "…" }] },
      { asset: "sUSDS", portal: "0x…", artifacts: […] },
    ],
  }],
  freezeAt: 1_793_000_000_000,   // from the registry; the chain confirms each portal froze
}

// one identity step per account, then one transition per portal pair
await upgradeIdentity({ from: v5, to: v6, account })
await migrate({ from: v5.dai, to: v6.main, account })      // refund proof in v5's bundle → deposit pipeline
await migrate({ from: v5.susds, to: v6.savings, account })
```

Where the v6 branch stands against this model:

| | Point | On v6 |
|---|---|---|
| Holds | One driver; funds through the deposit pipeline; artifacts by class id and sha256; pinned bundle; per-pass verification; generations passed in (sdk, front-core) | `advanceMetadataMigration`, `directMigrationDeposits`, `generation-v5` |
| Cheap | Worker around the typed bundle session; one transition kind for both flows; registry grown from `WalletSourceRollup`; web-wallet globals into a session object; migrate-at-open for run records | seams exist |
| Structural | One registry instead of profile chain plus manifests plus asset pairing (needs Oxide); freeze from the registry, not `FREEZE_AT`; `MigrationDetectionMount` (2.4k lines) into derived detection; multi-key run state into one `db.write` | future slices |

### 4.3 Persistence

- **A platform implements one interface, `DatabaseBackend`:** `get`, `getMany`, `range(prefix, { after, before, limit, reverse })` in key order, and an all-or-nothing `apply(ops)`. `memoryBackend` serves tests, `opfsBackend` the web over the wallet database's OPFS sqlite map, `fileBackend` the xmtp bot, and later SQLite on mobile. One contract suite in front-core (`test/engine/backendContract.ts`) runs against every backend.
- **`openDatabase(backend)` gives the `Database`, once per page:** committed reads, `scoped(prefix)`, and one serialized writer, `db.write(async (w) => …)`. Inside a write, `w.get` sees committed state plus that write's staged changes. The staged changes commit as one transaction when the function resolves, and nothing commits if it throws. The wallet runs in one tab, so there is no optimistic concurrency.
- **Writes that form one fact commit together.** A store write takes an optional `w`: a fact that spans stores opens one `db.write` and passes `w` to each. There is no transaction manager.
- **A persistent store keeps one key per record** (`acct/‹store›/‹id›` under the account's prefix) and one per index entry (`acct/‹store›.i/‹index›/‹value›/‹id›`, time values zero-padded). Its schema version is `acct/meta/‹store›`. There are no whole-collection blobs.
- **Index entries are written in the same transaction as their record.** The store diffs old against new, so an entry moves when its indexed field changes.
- **A new schema version runs the store's async `migrate` at open, then rebuilds its indexes** in chunks of about 200 records, each committed with its cursor, so an interrupted build resumes. `ready` resolves after the build. Storage migrations, the code that reads or moves an older build's stored data, live under the package's `storageMigrations/` directory (web-wallet's under `platform/storage/storageMigrations/`). Each file states its removal condition. They read legacy keys through the `Database`, never through `walletStorage`'s copy.
- **Migrate only what the chain can't give back.** Data the chain can rebuild migrates to empty and the scan refills it; data it cannot is carried forward. The old key is kept for one release.
- **A store's memory is its declared load plus its open queries, nothing else.** `view` holds what the spec's `load` declares: all, a window, or one index value. `store.where(index, key | range)` is a shared, read-only store of `{ records, loaded, failed }`: it loads on first subscribe, updates after commits that touch its range, and is released when unsubscribed. A new consumer gets an index, never a bigger window.
- **A failed commit rejects and changes nothing. A failed load or query reports `failed`, never empty.** Stores never retry; flows and the runtime's backoff do.
- **`walletStorage` keeps its synchronous full load only for the rollup migration** (§12). `opfsBackend` shares its connection and commit queue, so legacy writes and new transactions commit in call order. Its copy leaves out the persistent stores' `acct/` keys, which only the `Database` reads.
- **A store holds what two screens read.** Component state is only form input, focus, whether a sheet is open and measured layout.
- **Device keys** (the session tuple, the passkey identity map, the local settings and this browser's preferences) live in the wallet database beside the accounts' namespaces. The page loads them once into `Page.device` after the database opens, and each commit's writes update it. The account's identity is its own store, `acct/identity/current`. **Cross-navigation stashes** go through one `sessionStorage` helper, `tabStash`.
- **Nothing else touches storage.** `localStorage` keeps five keys, all read or captured before a database opens: `webwallet.endpoints`, `zkm_bid`, `webwallet.attribution`, `webwallet.inbound-invite` and `webwallet.theme`. A lint rule bans direct `localStorage` and `walletStorage` access outside platform storage. `scripts/store-map.mjs` lists every file that still keeps state through a legacy channel, and `slice-check` fails on one its baseline does not list.

**What each store loads**

| Store | Loads | Indexes and their readers |
|---|---|---|
| Activity | its newest 10 rows, which Home and the recent feed read | `time`: the Activity screen and the cutover sheet page older rows 50 at a time, the bell reads receives from 24 hours before its oldest unread one, the reorg monitor its 24-hour margin, and the Send and Contacts screens' recent people the newest 100 rows (approximate beyond the newest 100 rows). `hash`: the scan and the rescan dedupe, a hash-matched write, a deep link to a row. `request`: request resolution and payer approval, every row that pays a request (§12). `peer` (address or tag): contact chat, a stale tag's past address. `pending`: failing interrupted rows, arriving funds, the reorg monitor's pending rows, and Home's pending items. CSV export, the migration probes and other rollups' databases read a full range on demand. |
| Paylinks | every link the account made, which each feed folds into its funding row | `open`: the links still in escrow, which Home, the bell and the backup check list wherever their row sits. `claimed` (claim time): the bell's claim and reversal entries. `hash` (funding and refund hash): the rescan, the sweep and the migrated mark. `operation`: the create's own writes. A link is keyed by `paylinkIdentity`, so no key holds its secret. |
| Notifications | the unread ones | `unread`: the load, and the bell's activity range, which starts 24 hours before the oldest unread receive or claim. `seen` (first seen, or reported anew): the last 24 hours, which the bell lists with the load, and the limit's trim, once per page. "Already rang" checks read one record by id. |
| Requests | all (§12) | — |
| Withdrawals | all | `hash` (burn hash): the tracker's submit and hash lookups, and the adopt check of the withdrawal rescan and the historic import. |

### 4.4 State

**Rules**

1. **One owner per value.** Each value lives in one store, and only that store writes it. `createRequests` keeps its persistent store; the outside gets a view and named actions.
2. **Screens only read.** A screen reads a view with `useStore` and calls actions.
3. **Computed values are never stored.** A request's "paid" is computed from its payments.
4. **React never writes engine state.** A store gets its inputs when it is built (§4.6), never from an effect.
5. **Each record type changes state through one `<record>Transition`.** A fence (a guard that drops a stale or out-of-order event) lives only there, so every write path gets it.
6. **A store shows committed records only.** Its view and queries change once a commit lands; a failed write never shows anywhere. There are no pending reads, no `latest()`, no write counters and no synchronous reads.
7. **Writes that form one fact commit together, in one `db.write`.** A scan pass's rows and its cursor land together, or neither does.
8. **On abort, a run releases everything it holds, and every wait ends.**
9. **Records hold codes, never English:** `failure: { code: "tx.interrupted" }`.
10. **Amounts are bigint until they are formatted on screen.**
11. **A tx hash is durable before the node sees the tx.** After submit, "unsure" means "it exists".
12. **A fresh device rebuilds from the chain plus the master secret.** Local-only data is named and small.
13. **One tab, one account per page.** No cross-tab code; switching account reloads the page.
14. **A generation is passed in, never read from a global.**
15. **A change deletes what it replaces.** No shims, no parallel paths.
16. **No accidental complexity.** When a bug class recurs, delete the layer that causes it instead of adding a primitive to patch it.

**How state is built**

One domain, from disk to screen: payment requests. A request is created from a contact chat ("Request"), the Receive screen's code, or a request link. It is paid when funds arrive one of two ways: a private transfer that carries its id (filed as an activity row) or an Ethereum deposit to its address that gets claimed (a SIPA deposit). So "paid" is computed from those two, never stored.

```ts
// 1. Where an account's data lives: its own slice of the page's one wallet database.
const db = wallet.scoped(account.prefix) // wallet = openDatabase(opfsBackend), once per page

// 2. The records: one key per request, and one index entry per request's status.
//    saved.view — what `load` declares, here the pending requests; it changes once a commit lands.
const saved = persistentStore<StoredRequest, "status">(db, {
  prefix: "acct/requests", version: 4, id: (r) => r.id,
  indexes: { status: (r) => [r.status] },
  load: { index: "status", key: "pending" },
  migrate: (from, w) => importLegacyRequests(from, w), // reads the legacy blob through w
})

// 3. A screen's read of one request: the request, and the activity rows filed under its id, read
//    through activity's `request` index. A query loads on first subscribe and follows commits.
const request = useStore(saved.view, ({ records }) => records.find((r) => r.id === id))
const payments = useStore(activity.where("request", id))

// 4. What it shows is a pure selector over loaded records: computed, never stored.
const status = selectRequestStatus(request, payments.records)

// 5. A write: through the transition, committed when the promise resolves.
const cancel = (id: string) =>
  saved.apply(id, (row) => row && requestTransition(row, { type: "cancel" }, row.status))

// 6. One fact across stores: one transaction, its `w` passed to each write.
await db.write(async (w) => {
  for (const row of found) await activity.record(row, {}, w)
  w.put(SCAN_CURSOR, String(head))
})

// 7. The account's stores are built once per page, after sign-in.
function openSession(account: Account) {
  const db = wallet.scoped(account.prefix, ended.signal)
  const activity = createActivity({ db })
  const requests = createRequests({ db, activity })
  return { db, activity, requests }
}

// 8. A screen: reads a view, calls an action. It never builds or writes a store.
const { requests } = useSession()
const pending = useStore(requests.view)
<button onClick={() => requests.cancel(id)}>Cancel</button>
```

Steps 1–6 are the shape `createRequests` and the scan take on the async storage model. Steps 7–8 are `openSession` and `useSession`.

**Primitives**

| Primitive | What it is |
|---|---|
| `memoryStore(initial)` | A value in memory, gone on reload: `get`, `set`, `subscribe`. Its owner keeps it and hands out `.readonly`. Values are immutable: write a new object. |
| `derived(inputs, fn)` | A store whose value is `fn(inputs)`. Recomputes only when an input changed; `fn` is pure. |
| `batch(fn)` | Several store writes, heard as one change. |
| `openDatabase(backend)` | The `Database` over a platform's `DatabaseBackend`: committed `get`, `getMany` and `range`, `scoped(prefix)`, and one serialized writer. |
| `db.write(fn)` | One transaction. `fn` stages writes through its `w`, and `w.get` sees them. They commit when `fn` resolves, and nothing commits if it throws. |
| `persistentStore(db, spec)` | Saved records with indexes. `view` holds what `load` declares; `where(index, key \| range)` is a shared live read of `{ records, loaded, failed }`; `get`, `put`, `remove` and `apply` take an optional `w`; `ready` settles after the open's migration and index build. |
| `useStore(store, select?)` | The React read. Re-renders when the selection changes. |

`memoryStore` or `persistentStore`? If losing it on reload would be wrong, it is persistent. If it is rebuilt every session anyway (a running flag, sync progress, the clock), it is a memory store.

Derived values are selectors (`select*`), never state: the activity feed, arriving funds, balance plus arriving, notification text, the contact chat. They work in bigint end to end. Multi-step flows (onboarding, sign-in, deposit, withdraw, claim) are typed reducers; the screen flows below hold onboarding's and sign-in's. One shared clock store replaces the per-component `setNow(Date.now())` intervals. There is no event bus: "something happened" is a record in a store. Hooks never return JSX.

**Screen flows.** A screen whose steps span several async commands (signup, sign-in) builds one flow per mount with `useScreenFlow` (`ui/parts/useScreenFlow.ts`): a `memoryStore` of the screen's state, one pure `<screen>Transition` over it, and the commands, which read the latest render's inputs through `latest()`. The flow starts once the screen shows and aborts when it goes, so a command that ends after that commits nothing. The screen reads the state with `useStore` and calls the commands. The reducers (`signupTransition`, `signInTransition`) live beside their screens in `web-wallet`, not in the engine, because they classify `passkey-web` errors, which front-core does not import.

### 4.5 Task runtime

**Glossary**

The [wallet guidelines](../conventions/wallet-architecture.md#services) call a resource a **Service**.

| Name | Is | Never |
|---|---|---|
| `wallet` | the sdk `ObsidionWallet`: the PXE plus the node. It knows `wallet.networkId` (a string, the rollup's L1 address), read once at creation. | called `pxe` |
| `pxe` | only the PXE object itself, reached as `wallet.pxe` at the call that syncs it | a store, stage or variable holding anything else |
| `account` | the unlocked `ObsidionAccount` | `unlockedAccount`, `facts.account` |
| `token` | the `TokenService` for the wallet's token | a task |
| resource | async value with a lifetime (pending/ready/failed), built from input resources, rebuilt on input change, retried with a backoff. `wallet`, `account`, `token`, `teeSigner` are resources | a task, a store a task writes |
| task | periodic or one-shot work that reads resources and writes stores; declares `needs`, `after`, cadence, hidden pace, backoff | something that builds a resource |
| milestone | `firstBalance`, `depositsReplayed`, `movesReplayed`, `oldVersionsRead`, `historyAtHead`. Whoever reaches it marks it | a stage named after a resource |
| session | owns one account's resources, tasks, milestones, stores; built by the composition root with explicit deps | a wiring registry |

**Resources and tasks**

- **A resource is built, never fetched.** `resource(name, { from, lazy, backoff }, build)` builds its value from its `from` resources and rebuilds it when one changes. A `lazy` one builds on its first `start()`. A screen never holds one: the flow it starts awaits it with `ready()`.
- **A task runs while its needs are ready.** `task(name, spec)` declares its `needs` (resources), the milestones it waits for (`after`), its cadence (`every` ms or `"once"`), its pace while hidden (`whenHidden`, default `"pause"`) and its `backoff`. A run receives the need values. A task never builds a resource and never reads a global.
- **The runtime runs every background job.** `startRuntime(tasks, { db, milestones, visible })` owns timers, visibility, single flight, persisted backoff and the abort signal. A need leaving ready aborts the run in flight. `wake(task)` runs a task now, or after the run in flight. A run started by a wake, the start, a show or its needs arriving sees `woken`.
- **Runs are idempotent.** Running one twice gives the same state.
- **Progress saves with its records, in one `db.write`.**
- **A watcher that writes, sends or rings acts on saved records only,** which is what every store holds.
- **Durable jobs are ledgers that check the chain (`landed()`) before every attempt.**
- **Boot reconciles saved hashes before it fails anything.** A probe that throws means "unknown", never "none".
- **Every wait inside a run uses `within(work, label, { ms, signal })`,** so it ends on its work, its timeout or the abort.

```ts
// front-core/src/engine/withdrawals/withdrawalTracker.ts
task("withdrawalTracker", {
  needs: { wallet },                            // runs while the wallet is ready, and gets its value
  every: 20_000,                                // while visible
  whenHidden: 60_000,                           // a burn on L2 keeps advancing unwatched
  backoff: { baseMs: 20_000, maxMs: 300_000 },  // kept in the session's database
  async run({ wallet, signal }) {
    await within(store.ready, "withdrawals", { signal })
    // ...one pass over every record past submit, through wallet.node
  },
})

// front-core/src/core/services/moves/replayMoves.ts: waits for milestones first
after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },

session.wake(session.tasks.withdrawalTracker)  // a flow's burn is mined; joins a run in flight
```

- **The tasks:** transfer scan, SIPA observe, resolver payments, withdrawal tracker, reorg, operations settle, broadcast ledger, paylink rescan, the registration tasks (detection, rederive, heal, refund reconcile, entry and sponsored-rail readiness), migration probe, savings, XMTP inbox, XMTP device sync, and others.
- **The registration rederive derives, then seeds.** It derives every address the account's tag could have used and seeds each into the SIPA deposit store. The SIPA pass then watches them at no extra cost per address.
- **The sweep fee and the registration schedule are lazy session resources.** A screen starts them, and a failed read retries on the resource's backoff.
- **No `*Mount` components.** `openSession` starts the session's runtime. A visitor's session runs the tasks that need no account, such as the withdrawal tracker and the reorg pass.
- **Task state feeds a store,** so "Syncing deposits" and progress rows are selectors.
- **One sponsored-transaction primitive** (`runSponsored(op, build)`) with one stage type replaces the six copies.
- **Size:** about 1k LOC for the runtime plus ~40 LOC per task definition, against today's ~5.5–6k of plumbing.

**Operation lifecycle.** Every flow shows when the tab can't be closed, shows when it can, and resumes after a reload.

| From | Event | To |
|---|---|---|
| local | tx hash saved (durable) | sent: the tab may close |
| local | never proved, or the tab closed before the hash was saved | dropped |
| sent | mined | settled |
| sent | the chain says reverted | failed |
| settled | a reorg demotes the block | sent |

**Milestones and boot**

- **The PXE runs one job at a time,** the user's transaction first and background work second.
- **One user transaction at a time.** There is no transaction queue.
- **Boot order is the set of `after` declarations.** Each reader names the milestones it waits for, in order, and every wait has a bound that starts when the wait before it ends. A `Wait` is `true` (the milestone's own bound), a number of ms, or `{ ms, whenCatchingUp }`.
- **Whoever reaches a milestone marks it** (`milestones.mark`). A task waits with `after`, a screen with `useAfter`, and a run reads one with `reached`. The sync indicator is a view over milestones.
- **Boot is done when the app is operational:** the balance is settled and history is loaded.

| Milestone | Reached when | Waiting for it | Bound |
|---|---|---|---|
| `firstBalance` | first balance read | SIPA pass, Savings lookup, broadcasts, reorg sync, XMTP, migration probe | scan catch-up |
| `depositsReplayed` | first clean SIPA pass | paylink rescan, registration rederive; Savings moves and withdrawal rescan unless catching up | 60 s |
| `movesReplayed` | a catching-up device's Savings moves settled; at `firstBalance` otherwise | paylink rescan, registration rederive | 60 s |
| `oldVersionsRead` | what old versions hold was read | the sync indicator | 180 s after `firstBalance` |
| `historyAtHead` | activity scan reached head | deposit pool fill, historic imports, refunded links, the bell, the previous account's scan | 60 s |

### 4.6 Session

`openPage(config)` builds what every session shares once: the database, the device store, the auth service and the session lock. `openSession` builds an account's stores, and one React context (`useSession`) hands them down. Each store gets its inputs there, as other stores. A sign-in's commit makes its session current once its registrations and identity have loaded. Switching to another account reloads the page, so nothing follows an account change: there is no `switched` and no `getX()` getter. The session also carries what was global (registry, open generations, runtime, config, sdk), which replaces the 14 contexts, the static singletons, `getConfig()`, every `*ForTests` export and the global `beforeEach` DB reset.

### 4.7 Errors

```ts
type ErrorCode = "passkey.cancelled" | "passkey.noPrf" | "tag.taken" | "balance.insufficient"
  | "fee.sponsorPaused" | "net.capacity" | "net.unreachable" | "tx.interrupted" | "tx.dropped" | "unknown" // closed set
class WalletError extends Error { constructor(readonly code: ErrorCode, readonly data?: Record<string, string>, opts?: { cause?: unknown }) }
function toWalletError(e: unknown): WalletError   // the ONE normalizer: DOMException, viem, service bodies, circuit asserts
const CATALOG = { "tag.taken": { severity: "warn", retry: false, report: false }, /* … */ } satisfies Record<ErrorCode, Policy>
```

- **The engine emits codes and no prose.**
- **Records store `{ code, data }`, and analytics sends `code`.**
- **The words for each code live in `wallet-features`** (§4.8).
- **`catch` is allowed in only three places:**
  1. I/O adapters, which call `toWalletError`;
  2. the per-screen boundary plus one `useErrorPresenter`;
  3. `bestEffort(code, promise)` for genuinely skippable work, which logs the code instead of swallowing it.
- **Retries go through the runtime's backoff or one `retry(policy, fn)`.**
- **Lint rules:** `no-empty`, `no-floating-promises`, a ban on `.catch(() => {})`, and a ban on `.message` in JSX or `setState`.
- **Size:** about 1–1.5k LOC, against today's ~8–10k spread over 954 catch sites.

### 4.8 Copy

- **A feature's screens and components take their words from the feature's copy file in `wallet-features`,** which the web wallet and the mobile app share. A part in `ui/parts/` or a view in `ui/shell/` gets a colocated `Foo.copy.ts`. Each copy file is a plain object `as const`. Strings use `{name}` placeholders, and `fmt` reads them from the literal types, so a missing argument fails the typecheck. `copy/common.ts` holds phrases that recur.
- **Components contain no literals:** `react/jsx-no-literals`, plus a rule covering the `title`, `label`, `placeholder` and `aria-label` props.
- **`pnpm copy:lint` enforces the CLAUDE.md style rules:** "funds" not "money" outside the brand, US spelling, "reverted".
- **`pnpm copy:extract` emits one table** of key, string and file for review.
- **Non-engineers edit `*.copy.ts` in the GitHub web editor.** The typecheck catches a missing interpolation argument.
- **Copy is never asserted in tests.**

## 5. Test strategy

**Layers**

1. **Engine unit tests (node, no jsdom).** Only pure domain logic and state machines: SIPA attribution and phases, withdrawal phases, registration machine, migration driver, operations, fee and capacity math, selectors.
   - Dependencies are injected as in-memory fakes of the public interfaces.
   - Every fake has a contract test that runs the same cases against the real implementation (the `operationsParity.test.tsx` pattern).
   - Models to copy: `front-core/test/engine/contacts/contacts.test.ts` and `test/migration/migrationFlow.test.ts`.
2. **Sandbox integration tests.** About one suite per domain (deposit/SIPA, withdraw, paylink, registration, migration) at engine level, against the real sandbox. These replace the mocked-sdk suites such as `sipaClaims.test.ts`.
3. **Playwright, 8–10 journeys:** onboarding-claim, recovery, send, request, deposit, fresh-device deposit, withdraw, paylink (+swap), savings balances, migration. They assert outcomes (balances to the wei, rows by role or test id), not wording. Passkey and tag variants move into unit tests of the policy.
4. **React component tests** only for interaction contracts (focus, sheets), and few of them.

**Policy**

- **Banned:**
  - `vi.mock` of workspace modules, the design system, the router or the module under test;
  - tests that grep source (architecture rules become lint or dependency-cruiser rules);
  - copy pinning, snapshots and `*ForTests` exports;
  - test files over 600 lines.
- **Required tables:** every `<record>Transition` is tested as every event against every state. Every task has a start, hide, stop, restart and show table. Every source a screen waits on has a test where it arrives late.
- **Every write path has a failed-save test:** a save that fails produces no action, and the retry that lands does (`diskKv` with `fail(true)`).
- **e2e reads the screen, never storage.** An e2e assertion never changes to make a test pass.
- **Upstream drift tests are the only allowed reads outside the package**, per CLAUDE.md.
- **Any suite not in CI is deleted.**
- **A fix commit adds a test at the lowest layer that would have caught the bug,** and the test fails without the fix.

**Targets**

| | Target |
|---|---|
| Test LOC | ~15–20k (≤0.4× source) |
| Unit suite | <60 s wall |
| e2e | 8–10 journeys over 4 lanes, ~6–8 min critical path |
| Overall CI wall time | ~12 min, down from ~23 |

## 6. Sizing

Source LOC per area. The "Today" column includes wallet-only sdk code: that code is trimmed, not rewritten. The scenario table below measures against the §1 denominator, which excludes the sdk.

| Area | Today (≈) | Target (≈) |
|---|---|---|
| Kernel primitives: storage kernel, stores, task runtime, session, errors, generation registry | ~10k of plumbing spread across everything | 3–3.5k |
| Onboarding, sign-in, passkeys (incl. passkey-web) | 33k | 13–15k |
| SIPA deposit + broadcasts | 16k | 7–8k |
| Withdraw | 11k | 5–6k |
| Paylinks | 14k | 6–7k |
| Contacts, requests, receive, scan, XMTP | 14.6k | 6–7k |
| Activity, notifications | 14k | 3–4k (selectors) |
| Savings | 4k | 2k |
| Migration | 7.4k | 3–4k (one driver) |
| Copy | inline | ~3.5k |
| Dev demo + profiling | 4.7k | moved out of `src` to a dev-only package |

Domain stores and their selectors count in their feature rows. The overlap between rows is small.

| Scenario | Source | Tests | Total vs today |
|---|---|---|---|
| Same surface | ~55–60k (−55–58%) | ~18–20k | ~−75% |
| With §9 cuts | ~44–50k (−63–67%) | ~15k | ~−80% |

## 7. Do not port

- `TxLifecycleService` and its `PendingTxStore`, and the `TransactionTracker`/`GlobalEventEmitter` channels. Operations plus the transactions store replace them.
- `useTransactions` and `usePendingTx` (no callers).
- Cross-tab locks (`contactsLock.ts`, `withWebLock`) and `navigator.locks` leader election.
- `IStorageAdapter.watch/subscribe`.
- Legacy storage migrations, `NetworkStorage`'s persisted network list, and `rollupStorage`.
- `GENERATIONS`, `migrationFlow.ts`, `detectGenerations`, `activeGenerationNode`, and the legacy store names.
- Duplicate passkey files in `web-wallet/src/platform/auth/` (`passkeyErrors.ts` and five others; ~470 LOC with no app importers).
- Notification producers that persist English text. Notifications become a selector over records, plus `readAt`/`dismissedAt`.
- `isDemoMode()` checks in production files (22 files). The demo becomes a fake `Session`.
- `scripts/ui-capture`, `test/browser/*.mjs`, `test:qr` and `test:scan-qr`.
- Email-locked paylinks, if §9 confirms the cut. The path is off in every deploy today (~1.6k).

## 8. Build order

This is the clean-room order. The in-place path in §10 replaces it, and there generations come last, in their own slice. Each phase ends with its engine tests green and lint rules on.

**Phase 0: Ground rules.** Add the ESLint config (no JSX literals, no `.catch(() => {})`, no `vi.mock` of workspace modules, a ban on direct storage access, dependency boundaries) and the test policy. Create the `wallet-engine` package in the graph (`pnpm graph:check`).

**Phase 1: Generation registry and Session.**
- Registry schema, fetch and sha pin; `OpenGeneration`; storage and PXE namespace derivation.
- Decide where the registry is published (config-service vs Oxide manifest).

**Phase 2: Persistence kernel.**
- Port `walletStorage`.
- Add persistent stores, the codec, schema versions with migrations at open (rebuildable data migrates to empty), and the device and session helpers.

**Phase 3: Store primitive and domain stores.**
- `memoryStore`, `derived`, `useStore`, and stores for balances, transactions, operations, contacts, requests, registration and generations.
- Selector modules for activity and the balance.

**Phase 4: Task runtime.**
- Stages, the PXE lane, cadence, visibility and online handling, persisted backoff, and task state as a store.
- Port `BroadcastScheduler` and `OperationStore` semantics as the first durable tasks.

**Phase 5: Errors and copy infrastructure.** Codes, catalog, normalizer, presenter, `copy:lint` and `copy:extract`.

**Phase 6: Domain ports**, each with its sandbox integration suite. The order follows dependencies:
1. transfer scan + balance;
2. operations and submit boundary + `runSponsored`;
3. SIPA pipeline + broadcast ledger (hold the §3 benchmark);
4. registration and sign-in machines;
5. withdraw + reorg fence;
6. paylinks;
7. contacts, requests, XMTP;
8. savings;
9. migration driver over `Transition`.

**Phase 7: Views.**
- Screens per feature, from the Figma mockups.
- Each screen renders one machine state or selector, with a colocated copy file.

**Phase 8: Journeys and cutover.**
- Playwright journeys.
- The importer for the stores the chain cannot rebuild, from the old `wallet_<rollupVersion>` DB, written as a declared migration.
  - Under option 1 in §9 (v6-native), the new app opens a different DB, so the importer just reads across.
  - Under the alternative (build on v5), both apps would use the same DB name, so the new app needs either a distinct name or an in-place migration.
- Run both apps in parallel on staging, then cut over.

## 9. Decisions

Taken 2026-10-22:

1. **v6-native.** The new wallet targets v6. v5 is the first frozen generation, reached through `generation-v5`.
2. **No feature cuts.** The source target is the same-surface one (§6): −55–58% on source, about −75% overall.
3. **Fresh start at cutover.** No importer. Phase 8 drops the importer.
4. **State tooling: to be investigated.** The vertical slice compares the hand-rolled stores (§4.4) with a library behind the same selector API.
5. **Copy as plain TS.** Each screen gets a colocated `Foo.copy.ts` (`as const`). JSON with a generator was tried first and dropped as extra machinery.
6. **The generation registry moves in tandem with Oxide.** The schema is agreed with Oxide and extends their manifest; it is not a wallet-only document.

The options as first written:

1. **Cutover target.**
   - Recommended: build the new wallet v6-native and treat v5 as the first frozen generation through `feat/v6`'s `generation-v5` bundle. The new architecture's first real test is then a real transition, and the old app never needs a refactor.
   - Alternative: build on v5 `next` and cut over before v6, which couples less to v6 timing.
2. **Feature cuts that get source to −65%.** Candidates (≈LOC):
   - passkey device-matrix trimming (3–5k);
   - swap-on-withdraw + fresh-address withdrawals (3.1k);
   - registration quote/replace/refund mechanics (2–3k);
   - telemetry beyond a core (2k);
   - email paylinks (1.6k);
   - past-user proof (1k);
   - golden ticket (0.9k);
   - etherfi (0.45k).

   Two further scope questions don't move the source number above:
   - the Electron desktop app (5.4k) sits outside this scope;
   - dropping retired-generation refunds entirely would remove the migration driver (3–4k), which is a product and protocol call.
3. **Local state at cutover.**
   - Recommended: one importer for the stores the chain cannot rebuild. Contacts, requests and in-flight operations cannot be rebuilt from chain.
   - Alternative: require in-flight operations to settle and start every rebuildable store fresh, as #2107 did.
4. **State tooling.**
   - Recommended: hand-rolled stores (~150 LOC) plus typed reducers.
   - Alternatives: zustand or XState.
5. **Copy format for non-engineers.**
   - `.copy.ts` edited in the GitHub editor (recommended, type-checked);
   - or JSON files plus a generated type.
6. **Registry ownership.** Wallet config-service or the Oxide manifest. This needs a conversation with Oxide.

## 10. In-place refactor path (recommended 2026-10-22)

With no feature cuts, the domain code gets ported line for line either way. A clean room would only add structural freedom, and the kernel in §4 already existed in the tree as generalizations of `walletStorage`, `RecordStorage`, `OperationStore`, `BroadcastScheduler` and `bootPriority`. So the plan runs in place, one vertical slice at a time, on `next`.

**Conditions**

- **Each slice deletes its old path in the same PR stack.** Two patterns never coexist past one slice.
- **Mock-mirroring tests of a converted module are deleted and replaced with tests of the engine or the features,** never updated. The e2e journeys are the safety net.
- **A LOC ratchet per area,** for source and tests separately, is reported in every slice.

**Zero downtime**

- Storage migrations are forward-only and run at DB open, in one transaction.
- Old keys stay for one release, so a rollback still reads valid data.
- A store the chain can rebuild migrates to empty, which costs one fresh-device replay of about 20 s.
- Stores the chain cannot rebuild need real migrations here. Decision 3 ("fresh") covers only the v6 cutover.

**Slice order**

1. **Activity, balance and the transfer-scan task.**
   - Size: 9.5k source LOC in 27 files, 138 commits since June. Only 12 of these files (~213 lines) differ on `feat/v6`.
   - Deletes: `TxLifecycleService`, `PendingTxStore`, `TransactionTracker`, `GlobalEventEmitter`, `useTransactions`/`usePendingTx`, the notification producers and the triple `useActivityEntries`.
   - Builds: persistent stores, `memoryStore` and `derived` with selectors, the first runtime task, error codes for stored rows, and copy files for the row wording.
2. **Operations and the single `runSponsored` primitive.** The six copies of the sponsored sequence collapse into it.
3. **The SIPA gateway, split onto the task runtime.**
4. **Withdraw, paylinks, contacts/requests/XMTP, then savings.**
5. **Onboarding and sign-in machines.** This needs coordination with the registration owner.
6. **Generations (§4.2), last and in their own slice.** The registry is designed with Oxide in parallel and lands when the schema is agreed; until then, scopes derive from today's rollup version and `storageId`.

**Slice 1 exit criteria**

- The e2e journeys pass unchanged.
- Home reads one store, in bigint end to end.
- Boot-to-operational time is no worse.
- New tests mock no workspace modules.
- The old path is gone.
- The state-tooling comparison is written up.

**Size targets apply to the whole refactor and to each slice.** Overall, the refactor should cut about 70% of total code (source plus tests). App source is net-negative over each slice, measured with `scripts/slice-loc.mjs`. A slice that grows needs the owner's sign-off first, and the slice plan records the reason.

**A slice fails, and the in-place approach is reconsidered, if any of these holds:**

- An e2e journey has to change its assertions to pass.
- Boot-to-operational time gets worse.
- The old and new paths still coexist when the stack is done.

## 11. Recurring review findings

Slice 1's code review kept finding the same four bug shapes in different files. Each has one primitive that makes it impossible. Use the primitive; never patch the instance.

| Shape | What goes wrong | Primitive | Rule |
|---|---|---|---|
| **A. Engine state fed by React or by timing** | An effect pushes data into a store, or a store input is read once at first render. A change between that read and the subscribe is lost, and the screen stays on its placeholder. Seen in: the balances' token rows, the feed's upgrade-runs flag, identity and replaced registrations read inside a compute, migration notices written from effects. | A store gets its inputs when it is built, in `openSession`; a source not yet converted enters through `legacyStore`, which subscribes first, then reads | React never writes engine state. Stores derive from stores. A `derived` compute reads only its arguments. |
| **B. Progress saved apart from what it covers** | A cursor or "seen" marker lands while the records it covers are still in a background write. If the page dies or the write fails, those records are skipped forever. Seen in: transfer-scan rows vs cursor, paylink-rescan rows vs cursor, notification event vs state, the reorg "alerted" flag kept in memory. | `db.write(async (w) => …)`: the rows and the cursor commit as one transaction; a failed one leaves no trace in any read | A cursor commits with its records. Writes that form one fact commit together, each store's write taking the same `w`. A persistent store holds committed records only; inside the write, `w` reads what it staged. |
| **C. Transitions spread across methods** | Each write path re-implements part of a record's rules, so a fence (reorg epoch, terminal state, refund vs claim) holds in some paths and not others. Seen in: activity `settle`/`fail` vs `settleByHash`, a link's claimed/refunded flips, request cancel vs a payment landing, the notification cap re-ringing forgotten entries. | One pure `<record>Transition(record, event)` per record type (`activityTransition`, `requestTransition`, `notificationTransition`), tested as a table of every event against every state | Every write path calls the transition. No method patches a field the transition owns. |
| **D. Holds and waits across start, stop and abort** | Moving a loop from a component to the runtime changed when things start and stop. An aborted run kept a shared flag held, so Activity stayed loading after a restart. A wait inside a run outlived the run. | `within(work, label, { ms, signal })`: a wait that ends on its work, its timeout or the run's abort | On abort, a run releases everything it holds at once, and every wait ends. Nothing waits on a runtime that hasn't started. Every task has a start, hide, stop, restart and show test table. |

**Two one-off slips** to check for as well:
- **One variable held both the cached read and the "last notified" value** in `derived`. A read inside a batch then hid a change from subscribers.
- **Unit tests passed while a real boot stayed on its placeholder.** Every source a screen waits on needs a test where it arrives late.

**Before opening a PR**, check the diff against A, B, C and D. List any instance found outside the PR's scope in its description, rather than leaving it for review.

**Naming.**
- `memoryStore` and `persistentStore` make stores; `create*` builds a domain from them (`createActivity`, `createRequests`).
- `legacyStore` is the one adapter for a source not yet converted. It is temporary (§12).
- `<record>Transition` is a record's one transition function, in a file named after it.
- `select*` is a pure function that computes a view.
- `commit*` and `batch` are durable writes.
- `derived`, `within` and `wake` keep their common meaning.

## 12. Debt

What the code still holds that the design above does not. A change that resolves a row deletes it.

| Debt | Resolved by |
|---|---|
| Rollup-migration sources read through `legacyStore` / `legacyRecords`: old-version withdrawals and upgrade runs, page-wide singletons (`getOldVersionWithdrawalStore`, `UpgradeActivity.get`) that `app/sessionDeps.ts` hands each session. `IStorageAdapter`, `WebStorageAdapter` (which reads the storage id from `walletStorage` through `adapterAccount()`) and `RecordStorage` remain only for the rollup migration's stores | ZKM-1625: the generations slice converts or deletes them. |
| The rollup migration's page-wide singletons (`getOldVersionWithdrawalStore`, `UpgradeActivity.get`) hold one account's records for the page: the old-version withdrawals load once, on an account session's first read. One account per page depends on the reload | ZKM-1625, with the stores above. |
| Requests load all, and so do the activity rows that pay a request (the `request` index's full range). `resolveRequests` reads a request's status from its payments every time, so only the rows tell a paid request from a pending one | ZKM-1628: a time-ordered `paying` activity index and a lower bound that moves with the oldest open request; nothing computed is stored (§4.4 rule 3). |
| `walletStorage` full load for the rollup migration: the synchronous in-memory copy of the wallet database, read through `getItem` and `keys` by the rollup migration, the demo seed and auth's cross-rollup reads. The copy leaves out the persistent stores' `acct/` keys, but the load reads them before it drops them. | ZKM-1625: the load goes with the last rollup-migration reader. |
| Old-version withdrawal bell entries keep their start time after they settle; the record stores no settle time. | Converting old-version withdrawals to a persistent store with a settle time. |
| Four suites mock `session/session`: the migration suites `createWebMetadataMigrationSession`, `migrationDetectionMount`, `migrationScanBudget` and `sourceFrozenEscrows` | The generations slice: converting them to the real `openSession`. |
| Balances written outside the sync coordinator: `MigrationDetectionMount.tsx` and `createWebMetadataMigration.ts` record old-version holdings through the session's balance store | The generations slice. |
| `MigrationDetectionMount`, 2.4k lines | The generations slice: detection derived from records (§4.2). |
| A React component reports a milestone: `MigrationDetectionMount` marks `oldVersionsRead` | The generations slice (ZKM-1625), when it becomes a task. |
| No handling for an L1 sweep reorg after its SIPA deposit is claimed | ZKM-1680. |
| A deposit already stored but still `pendingClaim` counts twice until the next claim run, and a PXE store lost under a surviving wallet DB leaves the balance under-counted | ZKM-1684: an oxide `stored_deposits` token utility. |
| The SIPA tasks have no lifecycle test tables (§11 shape D) | ZKM-1682. |
| `SipaBroadcast.shownAt` is read only by its own setters | ZKM-1679, in its store migration. |
| A retired deployment's unshown pool records, and other rollups' legacy `.pool` keys, stay on disk | ZKM-1625. |
| English `Error`: `observeDeposit` in `backupRotationFlow.ts` | ZKM-1710 (backup rotation). |
| `walletStorage` readers outside converted domains: auth's cross-rollup reads (`WebPasskeyIdentityMap.readFromOtherDatabases`, `retiredSession`) and the fenced migration files (`oldVersionBalance`, `upgradeLock`) | ZKM-1625. |
| Test files over 600 lines with own-module `vi.mock`: the auth suites and backup's | ZKM-1712 (auth) and ZKM-1710 (backup). |
| The passkey identity map overwrites an unreadable map as empty | ZKM-1704. |
| The registration rebuild catches a claim-server failure (`rebuildBody` in `oxideRegistration.ts`) and picks its own retry delay | Accepted exception: throwing would surface `broadcastFailed` where the rebuild now defers. |
| Each identity save also writes the legacy `webwallet.identity` key, so a rollback build reads it | One release after ZKM-1631 ships: `stageIdentity` stops writing it. |
