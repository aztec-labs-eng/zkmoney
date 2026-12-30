---
title: Web wallet rewrite
description: Ground-up analysis of web-wallet, front-core and passkey-web, and a phased plan for a rewrite around one storage, state, task and error model with first-class generations
status: Draft
---

# Web wallet rewrite: analysis and plan

Written 2026-10-22. This document holds the sections that the [refactor preamble](./web-wallet-refactor-preamble.md) cites: §3, §4, §11 and §12. Each keeps its number.

Where this document differs from the [wallet guidelines](../conventions/wallet-architecture.md), the guidelines win.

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

**SIPA pipeline (#2718–#2729, `packages/front-core/src/oxide/sipaObservation.ts`)**

- **Every flavor is one subject:** SIPA address plus commitment.
- **Request budget per tick:** 3 `getLogs`, with up to 500 topics per filter, and 1 `eth_call` per 4,000 balances (`HoldingsReader`), all sent as one request. When such a call fails, Multicall3 reads its addresses, one request per 1,000 balances.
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

Done last, in its own slice.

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
| Structural | One registry instead of profile chain plus manifests plus asset pairing (needs Oxide); `MigrationDetectionMount` (2.4k lines) into derived detection; multi-key run state into one `db.write` | future slices |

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
