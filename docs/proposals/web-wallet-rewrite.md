---
title: Web wallet rewrite
description: Ground-up analysis of web-wallet, front-core and passkey-web, and a phased plan for a rewrite around one storage, state, task and error model with first-class generations
status: Draft
---

# Web wallet rewrite: analysis and plan

Written 2026-10-22. Nothing here is decided; §9 lists the open decisions.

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
- **Classify all local data as authoritative or a rebuildable cache.**
  - Cache: history, balances, SIPA observations, withdrawals, cursors.
  - Authoritative: operations, broadcast ledger, pending registration, hand-out stamps, upgrade approvals, contacts, requests, notifications, preferences.

**Generations**

- **The chain decides which generation is current** (rollup version cross-checked against the registry); the manifest's status is a hint.
- **Saved migration records never store the portal, recipient or asset**; they are re-derived each pass.
- **A probe that throws means "unknown", never "none".**
- **Only plain data crosses into another generation's code.**
- **Refuse stub refund circuits in production.**

**Product**

- **Copy decisions come from humans, and QA'd copy wins over small gains.**
- **The wording for an undone transaction is "reverted".**
- **Background work lives in the notification area.** Follow the mockups and add no new surfaces.
- **One transaction runs at a time.** A transaction queue was declined.

## 4. Target architecture

### 4.1 Packages

Keep `core`, `contracts`, `sdk`, `config-client` and `passkey-web` (its tests trimmed). Replace `front-core` with a framework-free engine:

- **`wallet-engine`.** No React, no DOM, no copy.
  - Contents: storage kernel, store primitive, task runtime, error codes, generation registry, session, and every domain pipeline.
  - It runs and is tested in plain node.
  - It is consumed by `web-wallet`, `cli/xmtp-bot` and the CI graph node.
- **`web-wallet`.** Platform adapters (OPFS, WebAuthn, XMTP client), React views, view-model selectors and copy files. Nothing else.

This turns the layer rule from "shared front-end library" (which nothing shares) into "engine vs view". That split is what lets ~90% of tests run without jsdom.

Gateways disappear. Domain services take a `Session` (§4.6) as an argument, instead of importing singletons and `getConfig()`.

Before porting anything under `front-core/src/oxide`, check which parts are generic Oxide client logic. Those parts go upstream per the CLAUDE.md rule; only the wallet-specific parts move into the engine.

### 4.2 Generations (first-class from day one)

```ts
interface ArtifactPin { name: string; classId: string; sha256: string }
interface Generation {
  id: string                                   // "mainnet-v6"
  runtime: { aztecVersion: string; bundle: "embedded" | { url: string; sha256: string } }
  rollup: { version: bigint; address: Address; l1ChainId: number }
  nodeUrls: string[]
  oxide: { manifestUrl: string; portal: Address }
  contracts: Record<ContractName, { address?: AztecAddress; classId: string }>
  artifacts: ArtifactPin[]                     // frozen, content-addressed; bundled copies are a cache
  status: "canonical" | "live" | "frozen" | "closed"
}
interface Transition { from: string; to: string; kind: "live-same-rollup" | "frozen-same-runtime" | "frozen-cross-runtime" }
interface GenerationRegistry { generations: Generation[]; transitions: Transition[] }  // fetched at runtime, sha-pinned
interface OpenGeneration { gen: Generation; node: AztecNode; readOnly: boolean }        // the session holds N
```

- **One registry, fetched at runtime and pinned by sha256,** replaces all eight current notions of a generation.
- **The storage namespace and the PXE store name derive from `Generation`.** No other code builds them.
- **Retired generations open lazily:** read-only, and only for residual probes or a migration run.
- **A frozen generation on another Aztec major runs through the pinned bundle (`feat/v6`'s `generation-v5`),** ideally in a Worker so the secret and the second WASM heap stay out of the page.
- **Migration is one driver chosen by `Transition.kind`.** It reuses the deposit pipeline for destination SIPAs. Detection becomes "frozen generations that hold residuals", and the UI derives from that.

### 4.3 Persistence

- **Keep `walletStorage`'s kernel semantics:** in-memory mirror, sync reads, ordered commits, `batch`, `flush`.
- **Above it, typed collections, one row per record** (no whole-collection blobs):

```ts
interface Collection<T> {
  name: string
  scope: "device" | "account"                  // namespace is structural: acct/<storageId>/<name> | device/<name>
  kind: "authoritative" | "cache"              // cache: wiped on version change; authoritative: migrated
  version: number
  codec: Codec<T>                              // bigint as decimal string, hex lowercased, one helper
  migrate?: (from: number, row: unknown) => T  // runs once at open, in one transaction
}
```

- **One change stream:** `onCommit`, filtered per collection.
- **Device keys** (≤10) live behind one typed `localStorage` helper. **Cross-navigation stashes** go through one `sessionStorage` helper.
- **Nothing else touches storage.** A lint rule bans direct `localStorage` and `walletStorage` access outside the kernel, replacing the AST test `rollupStorageScope.test.ts`.
- **Size:** about 1k LOC, against today's ~3.5–4k of persistence plumbing.

### 4.4 State: one primitive, one owner per value

```ts
interface Store<T> { get(): T; subscribe(fn: () => void): () => void; readonly hydrated: boolean }
function useStore<T, S>(store: Store<T>, select: (t: T) => S, eq?: (a: S, b: S) => boolean): S
```

Rules:

1. **Each domain has one store, and that store is its only writer:** balances, transactions, operations, deposits, withdrawals, requests, contacts, savings, registration, generations. Stores load from collections and write through them. `hydrated` belongs to the store, never to a hook.
2. **Derived values are pure selectors, never state:** the activity feed, arriving funds, balance + arriving, notification text, contact chat. They work in bigint end to end. A screen is `useStore(store, selector)` plus local UI state.
3. **No event bus.** "Something happened" is a record in a store. Analytics subscribes to store transitions in one module.
4. **Component-local state is limited** to form input, focus and sheet open/closed. Anything two screens read goes in a store.
5. **Hooks never return JSX.** Multi-step flows (onboarding, sign-in, deposit, withdraw, claim) are typed reducers in the engine: `(state, event) → state` plus effect descriptors. Each screen renders one machine state. No library is needed.
6. **One shared clock store** replaces the six `setNow(Date.now())` intervals.

### 4.5 Task runtime (generalized `bootPriority`)

```ts
type Stage = "notes" | "deposits" | "settled" | "history" | "restore"
interface TaskDef<C = unknown> {
  id: string
  stage: Stage                                 // waits are bounded
  after?: string[]                             // first clean run of these
  needs: ("unlocked" | "pxeReady" | "online" | "visible")[]
  cadence: { visible: number; hidden: number | "pause"; idle?: number } | "once" | "onWake"
  backoff?: { baseMs: number; maxMs: number }  // persisted nextAttemptAt
  settles?: Stage
  run(ctx: TaskCtx<C>): Promise<{ active: boolean }>  // idempotent; single-flight + rerun-if-woken
}
interface TaskCtx<C> {
  signal: AbortSignal
  cursor?: C
  commit(next: C): Promise<void>               // only after the pass's writes land
  pxe<T>(prio: "user" | "background", job: () => Promise<T>): Promise<T>  // the one PXE lane
  wake(id: string): void
}
```

- **About 18 tasks:** transfer scan, SIPA observe, resolver payments, withdrawal tracker, reorg, operations settle, broadcast ledger, paylink rescan, registration, migration probe, savings, XMTP inbox, XMTP device sync, and others.
- **No `*Mount` components.** The session starts the runtime on unlock and stops it on lock.
- **The user's own transaction goes through `ctx.pxe("user")`.** That makes the PXE ordering explicit, instead of four gates plus a comment.
- **Task state feeds a store,** so "Syncing deposits" and progress rows are selectors.
- **Durable jobs** (operations, broadcasts) are tasks over their ledger.
- **One sponsored-transaction primitive** (`runSponsored(op, build)`) with one stage type replaces the six copies.
- **Size:** about 1k LOC for the runtime plus ~40 LOC per task definition, against today's ~5.5–6k of plumbing.

### 4.6 Session

One object passed explicitly: `{ registry, generations: OpenGeneration[], storage, stores, runtime, config, sdk, errors }`. One React context exposes it. This replaces the 14 contexts, the static singletons, `getConfig()`, every `*ForTests` export and the global `beforeEach` DB reset.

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
- **Copy for each code lives in `errors.copy.ts`** (§4.8).
- **`catch` is allowed in only three places:**
  1. I/O adapters, which call `toWalletError`;
  2. the per-screen boundary plus one `useErrorPresenter`;
  3. `bestEffort(code, promise)` for genuinely skippable work, which logs the code instead of swallowing it.
- **Retries go through the runtime's backoff or one `retry(policy, fn)`.**
- **Lint rules:** `no-empty`, `no-floating-promises`, a ban on `.catch(() => {})`, and a ban on `.message` in JSX or `setState`.
- **Size:** about 1–1.5k LOC, against today's ~8–10k spread over 954 catch sites.

### 4.8 Copy

- **Each screen or component gets a colocated `Foo.copy.ts`**: a plain object `as const`. Strings use `{name}` placeholders, and `fmt` reads them from the literal types, so a missing argument fails the typecheck. `copy/common.ts` holds phrases that recur.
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
   - Models to copy: `front-core/test/storages/ContactStorage.test.ts` and `test/migration/migrationFlow.test.ts`.
2. **Sandbox integration tests.** About one suite per domain (deposit/SIPA, withdraw, paylink, registration, migration) at engine level, against the real sandbox. These replace the mocked-sdk suites such as `sipaClaims.test.ts`.
3. **Playwright, 8–10 journeys:** onboarding-claim, recovery, send, request, deposit, fresh-device deposit, withdraw, paylink (+swap), savings balances, migration. They assert outcomes (balances to the wei, rows by role or test id), not wording. Passkey and tag variants move into unit tests of the policy.
4. **React component tests** only for interaction contracts (focus, sheets), and few of them.

**Policy**

- **Banned:**
  - `vi.mock` of workspace modules, the design system, the router or the module under test;
  - tests that grep source (architecture rules become lint or dependency-cruiser rules);
  - copy pinning, snapshots and `*ForTests` exports;
  - test files over 600 lines.
- **Upstream drift tests are the only allowed reads outside the package**, per CLAUDE.md.
- **Any suite not in CI is deleted.**
- **A fix commit adds a test at the lowest layer that would have caught the bug.**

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
| Kernel primitives: storage kernel, `Store<T>`, task runtime, session, errors, generation registry | ~10k of plumbing spread across everything | 3–3.5k |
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
- `GENERATIONS`, `stack: "v4"` branches, `migrationFlow.ts`, `detectGenerations`, `activeGenerationNode`, and the legacy store names.
- Duplicate passkey files in `web-wallet/src/platform/auth/` (`passkeyErrors.ts` and five others; ~470 LOC with no app importers).
- Notification producers that persist English text. Notifications become a selector over records, plus `readAt`/`dismissedAt`.
- `isDemoMode()` checks in production files (22 files). The demo becomes a fake `Session`.
- `scripts/ui-capture`, `test/browser/*.mjs`, `test:qr` and `test:scan-qr`.
- Email-locked paylinks, if §9 confirms the cut. The path is off in every deploy today (~1.6k).

## 8. Build order

This follows your order. Generations and errors move earlier because storage namespacing and stored records depend on them. Each phase ends with its engine tests green and lint rules on.

**Phase 0: Ground rules.** Add the ESLint config (no JSX literals, no `.catch(() => {})`, no `vi.mock` of workspace modules, a ban on direct storage access, dependency boundaries) and the test policy. Create the `wallet-engine` package in the graph (`pnpm graph:check`).

**Phase 1: Generation registry and Session.**
- Registry schema, fetch and sha pin; `OpenGeneration`; storage and PXE namespace derivation.
- Decide where the registry is published (config-service vs Oxide manifest).

**Phase 2: Persistence kernel.**
- Port `walletStorage`.
- Add collections, the codec, schema versions with migrations at open, the authoritative/cache split, and the device and session helpers.

**Phase 3: Store primitive and domain stores.**
- `Store<T>`, `useStore`, and stores for balances, transactions, operations, contacts, requests, registration and generations.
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
- The importer for authoritative collections from the old `wallet_<rollupVersion>` DB, written as a declared migration.
  - Under option 1 in §9 (v6-native), the new app opens a different DB, so the importer just reads across.
  - Under the alternative (build on v5), both apps would use the same DB name, so the new app needs either a distinct name or an in-place migration.
- Run both apps in parallel on staging, then cut over.

## 9. Decisions

Taken 2026-10-22:

1. **v6-native.** The new wallet targets v6. v5 is the first frozen generation, reached through `generation-v5`.
2. **No feature cuts.** The source target is the same-surface one (§6): −55–58% on source, about −75% overall.
3. **Fresh start at cutover.** No importer. Phase 8 drops the importer.
4. **State tooling: to be investigated.** The vertical slice compares a hand-rolled `Store<T>` with a library behind the same selector API.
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
   - Recommended: one importer for the authoritative collections. Contacts, requests and in-flight operations cannot be rebuilt from chain.
   - Alternative: require in-flight operations to settle and start caches fresh, as #2107 did.
4. **State tooling.**
   - Recommended: a hand-rolled `Store<T>` (~150 LOC) plus typed reducers.
   - Alternatives: zustand or XState.
5. **Copy format for non-engineers.**
   - `.copy.ts` edited in the GitHub editor (recommended, type-checked);
   - or JSON files plus a generated type.
6. **Registry ownership.** Wallet config-service or the Oxide manifest. This needs a conversation with Oxide.

## 10. In-place refactor path (recommended 2026-10-22)

With no feature cuts, the domain code gets ported line for line either way. A clean room would only add structural freedom, and the kernel in §4 already exists in the tree as generalizations of `walletStorage`, `RecordStorage`, `OperationStore`, `BroadcastScheduler` and `bootPriority`. So the plan runs in place, one vertical slice at a time, on `next`.

**Conditions**

- **Each slice deletes its old path in the same PR stack.** Two patterns never coexist past one slice.
- **Mock-mirroring tests of a converted module are deleted and replaced with engine tests,** never updated. The e2e journeys are the safety net.
- **A LOC ratchet per area,** for source and tests separately, is reported in every slice.

**Zero downtime**

- Storage migrations are forward-only and run at DB open, in one transaction.
- Old keys stay for one release, so a rollback still reads valid data.
- A cache can be wiped and rebuilt, which costs one fresh-device replay of about 20 s.
- Authoritative collections need real migrations here. Decision 3 ("fresh") covers only the v6 cutover.

**Slice order**

1. **Activity, balance and the transfer-scan task.**
   - Size: 9.5k source LOC in 27 files, 138 commits since June. Only 12 of these files (~213 lines) differ on `feat/v6`.
   - Deletes: `TxLifecycleService`, `PendingTxStore`, `TransactionTracker`, `GlobalEventEmitter`, `useTransactions`/`usePendingTx`, the notification producers and the triple `useActivityEntries`.
   - Builds: the storage collections, `Store<T>` with selectors (where the decision-4 comparison runs), the first runtime task, error codes for stored rows, and JSON copy for the row wording.
2. **Operations and the single `runSponsored` primitive.** The six copies of the sponsored sequence collapse into it.
3. **The SIPA gateway, split onto the task runtime.**
4. **Withdraw, paylinks, contacts/requests/XMTP, then savings.**
5. **Onboarding and sign-in machines.** This needs coordination with the registration owner.
6. **Generations.** The registry is designed with Oxide in parallel and lands when the schema is agreed; until then, scopes derive from today's rollup version and `storageId`.

**Slice 1 exit criteria**

- The e2e journeys pass unchanged.
- Home reads one store, in bigint end to end.
- Boot-to-operational time is no worse.
- New tests mock no workspace modules.
- The old path is gone.
- The state-tooling comparison is written up.

**Size targets apply to the whole refactor, not to one slice.** Overall, the refactor should cut about 70% of total code (source plus tests). A single slice may be flat on size when it removes structural debt, such as duplicate sources of truth, event buses, singletons or float amounts.

**A slice fails, and the in-place approach is reconsidered, if any of these holds:**

- An e2e journey has to change its assertions to pass.
- Boot-to-operational time gets worse.
- The old and new paths still coexist when the stack is done.

## 11. Recurring review findings

Slice 1's code review kept finding the same four bug shapes in different files. Each has one primitive that makes it impossible. Use the primitive; never patch the instance.

| Shape | What goes wrong | Primitive | Rule |
|---|---|---|---|
| **A. Engine state fed by React or by timing** | An effect pushes data into a store, or a store input is read once at first render. A change between that read and the subscribe is lost, and the screen stays on its placeholder. Seen in: the balances' token rows, the feed's upgrade-runs flag, identity and replaced registrations read inside a compute, migration notices written from effects. | `storeFrom(source)` / `storeFromKey(kv, key)`: subscribe first, then read; re-read on every change; the latest read wins | React never writes engine state. Stores derive from stores. A `derived` compute reads only its arguments. |
| **B. Progress saved apart from what it covers** | A cursor or "seen" marker lands while the records it covers are still in a background write. If the page dies or the write fails, those records are skipped forever. Seen in: transfer-scan rows vs cursor, paylink-rescan rows vs cursor, notification event vs state, the reorg "alerted" flag kept in memory. | `commitWithCursor(rows, cursor)` / `commitAll(parts)`: one transaction, undone in memory if it fails | A cursor commits with its records. Writes that form one fact save together. A dedupe or fire-once check, and any watcher that writes or sends something, reads saved state (`collection.saved`), never the in-memory view. |
| **C. Transitions spread across methods** | Each write path re-implements part of a record's rules, so a fence (reorg epoch, terminal state, refund vs claim) holds in some paths and not others. Seen in: activity `settle`/`fail` vs `settleByHash`, a link's claimed/refunded flips, request cancel vs a payment landing, the notification cap re-ringing forgotten entries. | One pure `<record>Transition(record, event)` per record type (`activityTransition`, `requestTransition`, `notificationTransition`), tested as a table of every event against every state | Every write path calls the transition. No method patches a field the transition owns. |
| **D. Holds and waits across start, stop and abort** | Moving a loop from a component to the runtime changed when things start and stop. An aborted run kept a shared flag held, so Activity stayed loading after a restart. A wait inside a run outlived the run. | `within(work, label, { ms, signal })`: a wait that ends on its work, its timeout or the run's abort | On abort, a run releases everything it holds at once, and every wait ends. Nothing waits on a runtime that hasn't started. Every task has a start, hide, stop, restart and show test table. |

**Two one-off slips** to check for as well:
- **One variable held both the cached read and the "last notified" value** in `derived`. A read inside a batch then hid a change from subscribers.
- **Unit tests passed while a real boot stayed on its placeholder.** Every source a screen waits on needs a test where it arrives late.

**Before opening a PR**, check the diff against A, B, C and D. List any instance found outside the PR's scope in its description, rather than leaving it for review.

**Naming.**
- `create*` for anything that owns writable state: `createStore`, `createActivity`, `createRequests`.
- `*From` for adapters that turn a source into a store: `storeFrom`, `storeFromKey`, `storeFromRecords`.
- `<record>Transition` for each record's one transition function, in a file named after it.
- `commit*` for durable writes: `commitAll`, and `commitWithCursor` for records plus their cursor.
- `derived`, `batch`, `within`, `wake` and `switched` keep the vocabulary of the libraries people already know.
