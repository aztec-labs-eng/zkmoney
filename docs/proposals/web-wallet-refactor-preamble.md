---
title: Web wallet refactor, agent preamble
description: The preamble pasted at the top of every prompt that builds a refactor slice, so the architecture rules and the hard-won invariants hold
status: Draft
---

# Preamble for refactor prompts

Paste everything below the line at the top of every prompt that builds part of the web wallet refactor. The slice-specific task follows it.

---

You are working on the in-place refactor of the zk.money web wallet (`packages/web-wallet`, `packages/front-core`, `packages/passkey-web`). Before writing code, read `docs/proposals/web-wallet-rewrite.md` (§3, §4, §10, §12). The task below this preamble names the slice, its scope and the behavior changes that are approved. The goal is less code with the same product: each slice deletes more app source than it adds (see "Slice scope and size"), and no change alters behavior beyond what the task approves.

## Stop and report instead of guessing

Stop, and report back without implementing, when any of these applies:

- A change would alter user-visible behavior, stored data meaning, analytics event names or `flow` values, or an e2e assertion, and the task does not approve it.
- A design choice is not settled by this preamble or the task.
- An invariant below seems to block the refactor. Do not work around it.
- You would need to copy, port or patch `@oxide/*` or `@aztec/*` logic. Upstream it instead (CLAUDE.md rule).
- An environment failure (build outputs, sandbox, OPFS) is not caused by your change. Report it; do not repair it.
- You would leave part of the slice's scope as a new issue. Solve it in the slice, or report it. A new issue needs the deferral cap below.

## Architecture rules for new and converted code

**Engine** (`front-core/src/engine/` and the domain stores)
- No React, DOM or copy. It must run in plain node.
- Dependencies are passed in. No new singletons, `getInstance`, module-level mutable state or `*ForTests` exports.
- State lives only in stores: `memoryStore` for a value of this page load, `persistentStore` for saved records and its `where` stores for indexed reads, `derived` for computed values. One store per domain, and that store is its only writer. No new listener `Set`s, event emitters or `subscribe*` variants.
- Async appears only where a store loads or writes. Selectors are pure and synchronous over loaded records, and React reads stores and queries through `useStore`.
- Derived values (feeds, totals, "arriving", notification lists, labels) are pure selectors. Never store them.
- **React never writes engine state.** A store gets its inputs when it is built. Stores derive from stores. No effect pushes data into a store, and no store input is captured once at first render.
- A source not yet converted enters the engine through `legacyStore`, a temporary adapter that subscribes before it reads and carries its own loaded flag. It is deleted when its source becomes a persistent store.
- `openSession(deps)` builds a session's stores once per page, and `switchSession(namespace, handoff?)` makes it the page's current session. One context (`useSession`) hands the stores down. There is no `switched` and no `getX()` getter: switching account reloads the page.
- **Each record type changes state through one transition function.** Every fence (reorg epoch, terminal states, hash before `sent`) lives only there, and every write path calls it.
- **A domain record extends its operation and never duplicates it.** The operation holds the lifecycle: the phase, the hash saved before `sendTx`, the failure, the start and end, and running on this page. A domain record (a link) keeps only its domain facts plus `operationId`; `DomainRecord<T>` rejects a lifecycle key at compile time. Every reader joins the two through `withOperation`, and every generic surface (the bell, the leave guard, the hand-off, the boot sweep) reads operations alone.
- **An own transfer is its operation.** A send, claim or refund this device makes has no transfer row: its operation carries a typed payload (`kind`, `payload`) and the feed derives its row (`operationRows`). The transfer scan files no row for a hash an operation holds, and settles that operation instead. The ReorgMonitor is the one reorg detector: it reopens (`demoted`) an operation whose transaction a reorg removed, and `resolveSent` settles or fails it again. The `transfers` store keeps every transfer the chain shows that this device did not start, in both directions, and the own rows older builds saved.
- Amounts are `bigint` from end to end. No `Number`, `toFixed` or `parseUnits(float)` on an amount.
- Domain facts come from record fields, never parsed back out of display strings.

**Storage**
- Only through persistent stores: `persistentStore(db, spec)` over the account's `Database` (`openDatabase(backend).scoped(prefix)`). It keeps one key per record (`acct/<store>/<id>`) and its index entries (`acct/<store>.i/<index>/<value>/<id>`), with a schema version and an async `migrate` at open that also builds the indexes. Reads and writes are async.
- A store holds in memory only what its spec's `load` declares (all, a window, or one index value) plus its open `where(index, key | range)` stores. Both hold committed records only, as `{ records, loaded, failed }`. A new consumer gets an index, never a bigger window.
- Writes that form one fact commit in one `db.write(async (w) => …)`, with `w` passed to each store's `put`, `remove` or `apply`. Inside it, `w.get` and `get(id, w)` see what the write staged.
- No synchronous reads, no pending or optimistic copy, no `latest()`, no write counters. Selectors stay pure, and no effect fetches.
- A failed commit rejects and changes nothing. A failed load or query reports `failed`, never empty. Stores never retry; flows and the runtime's backoff do.
- A platform implements only `DatabaseBackend` and passes the shared contract suite (`test/engine/backendContract.ts`).
- No direct `walletStorage`, `localStorage` or `sessionStorage` outside platform storage and storage migrations. `localStorage` keeps four keys, each read or captured before a database opens: `webwallet.endpoints`, `zkm_bid`, `webwallet.attribution` and `webwallet.inbound-invite`. Tab stashes stay in `sessionStorage` through `tabStash`.
- Storage migrations, the code that reads or moves an older build's stored data, live under a `storageMigrations/` directory: `front-core/src/storageMigrations/`, and web-wallet's `platform/storage/storageMigrations/`. Each file opens with `/** Storage migration: <what it carries>. Remove when <condition>. */`.
- Keep migrations to a minimum. If the data can be recovered from chain plus the master secret at reasonable cost (about one fresh-device replay, a few seconds of L1/node reads), its store migrates to empty and the scan refills it. Carry data forward only when the chain cannot give it back, and say in the report why a rebuild was not enough.
- Legacy keys are read once by the migration, through the `Database`, and kept for one release; they are never written again.

**Background work**
- Only as runtime tasks (`runtime.ts`) that declare the resources they need (`needs`) and the milestones they wait for (`after`), with a cadence, single flight, persisted backoff and an `AbortSignal`.
- No `*Mount` components, and no `setInterval`/`setTimeout` loops in components or hooks. Use the shared clock store.
- Every wait on outside state (a poll of the node, L1 or a service) waits on the page's `Pace` (`@obsidion/core/cadence`), from `RuntimeDeps` or the session, never on its own timer. A runtime task's cadence already does. An E2E world wakes the pace when its chain moves, so a poll on its own timer costs a test its full interval. A backoff and the clock are not polls and keep their timers.

**Errors**
- Throw or return `WalletError(code)`. Records store `failure: { code, detail? }`, and `detail` is never rendered.
- `catch` is allowed only in I/O adapters (which convert with `toFailure` from `@obsidion/core/errors`), in the screen-level presenter or boundary, and in `bestEffort(code, …)`.
- Never `.catch(() => {})`, and never put `err.message` into UI state.

**Views**
- Read through `useStore(store, selector)`. Component-local state is limited to form input, focus, sheet open/closed and measured layout.
- Hooks never return JSX.
- Every user-visible string comes from the colocated `Foo.copy.ts`, a plain object `as const`, and renders through `fmt`, which type-checks its `{placeholders}`.
- No string literals in JSX or in `title`/`label`/`placeholder`/`aria-label`/`alt`.
- A component lives in its own folder: `Foo/Foo.tsx`, `Foo/Foo.module.css` for the rules only it uses, and `Foo/Foo.copy.ts`. Importers import `./Foo/Foo`; there are no barrel `index.ts` files. A rule or string several components share stays in the nearest shared sheet or copy file.

**Layout** (`packages/web-wallet/src`, ZKM-1668). Each slice moves the code it converts to its target place. No big-bang move happens.

```
app/        composition root: entry, routes, gates, boot views, AppShell, sessionTasks.ts
session/    openSession, resources, runtime wiring, account identity, shared stateful services
platform/   browser adapters only: storage/ (with storage/storageMigrations/), auth/, xmtp/, pxe/, desktop/, generations/, shims/
features/<x>/   one folder per domain: views, view-model selectors, thin flows, <x>Tasks.ts
ui/         presentational parts with no session access
copy/  errors/  telemetry/  dev/
```

- Features are ranked, lowest first. A feature imports only features below it, and nothing adds an import cycle. The order: `token`, `fees`, `identity`, `sipa`, `registration`, `invite`, `cutover`, `allowance`, `operations`, `limits`, `deposit`, `withdraw`, `savings`, `broadcasts`, `migration`, `paylink`, `contacts`, `onboarding`, `backupPasskey`, `requests`, `receive`, `scan`, `notifications`, then `home`, `activity`, `settings` and `upgrade`. A slice may reorder two features once it removes the imports that forced the order, and it updates this list.
- `registration` holds the headless registration rail (rails, sponsorship, `webRegistration`, terms, resume), and `onboarding` holds the onboarding screens. `sipa` holds the low-level SIPA L1 code that registration and deposit share.
- Shared state and services (the identity, the L1 wallet, the operations lifecycle) go to `session/`. A component that reads the session and that several features use lives in the lowest feature that owns it. A component that never reads the session goes to `ui/`. Engine logic goes down to front-core.
- `session/` imports no feature. Features reach it through `app/sessionTasks.ts`. `platform/` imports only `platform/` and workspace packages. Production code imports nothing from `dev/` except `dev/demoFlag.ts`.
- Move what you convert. Every file a slice converts or substantially rewrites moves to its target path. Every component it touches moves into its folder (`Foo/Foo.tsx`, `Foo.module.css`, `Foo.copy.ts`), with its copy and its own CSS rules extracted. Make each move a pure `git mv` commit before the commit that edits the file, so review and rebases follow the rename. Update every importer, lint list, ui-capture fixture and doc path in the same PR.

**Comments:** terse, and they describe the system as it is now (CLAUDE.md "Code comments"). Line width is 100. US spelling.

**Lint and format:** every file you migrate is added to its package's `eslint.config.mjs` (from `@obsidion/lint-config`). ESLint runs inside the package's `typecheck`. `node scripts/debt-check.mjs` checks every line the slice adds since its merge base with the branch it targets (`origin/main` by default), on a lint list or not, and CI3 runs it (`scripts/run_test.sh debt-check`). Each rule above has these checks:

| Rule | Check |
| --- | --- |
| Errors: throw `WalletError(code)`, no `err.message` in UI state | lint throw rule on the `engine`, `react` and `views` lists, and `debt-check` on added lines in other files. Lint on every file but tests in web-wallet, front-core and passkey-web reports each read of an error's `message` in a component or hook: a catch or rejection handler's parameter, a cast to an `Error` type, a new `…Error`, an `instanceof` check's subject, or a binding named `e`, `err`, `error`, `cause` or `exception` (`local/message-in-state`). Each existing case carries a disable that names its owning issue |
| No swallowed errors, no empty `catch` | lint |
| Copy and JSX literals | lint `views` list (JSX text and `title`/`label`/`placeholder`/`aria-label`/`alt` literals); `debt-check` on added lines in other components |
| No copy in tests | `copyFreeTests` + `debt-check` |
| No `vi.mock` | lint + `debt-check` |
| No timers in components or hooks, a pace's polls included | lint on every file but tests in web-wallet, front-core and passkey-web: each `setTimeout`, `setInterval` or pace `every`/`after`/`wait` in a component, a `use*.ts` file or a file that defines a hook (`local/timer-in-view`). Each existing case carries a disable that names its owning issue |
| Engine: no React, no event emitters, no floating promises | lint |
| Hooks rules | lint |
| Prettier format | lint |
| Compiler strictness | `@obsidion/lint-config/tsconfig.strict.json`, every package (ZKM-1665) |
| Layout: ranked feature imports, `session/` imports no feature, `platform/` imports only `platform/`, no new cycles, no production import from `dev/` but `dev/demoFlag.ts`, no engine code in `ui/` or a component folder, a complete folder for each linted component (a CSS module only when it has styles of its own) | `debt-check`, which reads the order above and fails on an entry that `scripts/debt-check-layout-baseline.txt` does not list. A slice that removes a listed entry prunes it with `--write-layout-baseline` and adds none. Each entry names its owning issue after `  # ` |
| No direct `localStorage`, `sessionStorage` or `indexedDB` outside `platform/storage/`, `storageMigrations/` and `dev/`, and no `walletStorage` outside `platform/storage/` and `storageMigrations/` | lint on all of `src/` in web-wallet, front-core and passkey-web (`migrated({ debt: true })`), and on migrated paths for `walletStorage`; the package's `storageBaseline` lists the files not yet fixed. Each legacy store channel (`@obsidion/lint-config`'s `legacyStores.mjs`, which `scripts/store-map.mjs` counts) is lint debt on all of `src/` (`local/legacy-store`), reported at its first use in the file. Each existing channel carries a disable that names its owning issue |
| A storage migration opens with a block comment that names it ("Storage migration:") and states "Remove when" | lint on every file under a `storageMigrations/` directory in web-wallet, front-core and passkey-web (`local/storage-migration-header`) |
| A flow takes the session it runs in: no read of the current session outside React | lint on every file but tests in web-wallet, front-core and passkey-web: each `openedSession.get()` or `session()` call through a named, aliased, namespace or dynamic import of `session/session` (`local/session-accessor`) |
| No new module state: a module-level `let` or `var`, a module-level `const` whose initializer holds a `Map`, `Set`, `WeakMap`, `WeakSet`, store (`memoryStore`, `persistentStore`, `createExternalState`) or other class instance outside a function, other than a value builtin such as `TextEncoder`, `URL` or a typed array, a module-level `const` that reads `X.instance`, a static class field that is not `readonly`, a static `instance` or `instances`, or an assignment to a `globalThis` property. A `const` typed `ReadonlySet`, `ReadonlyMap` or `Readonly<…>`, and a `memoryStore(…).readonly` sentinel, are not state | lint debt rule (`no-restricted-syntax`) on all of `src/` in web-wallet, front-core and passkey-web (`migrated({ debt: true })`). Each existing case carries a disable that names its owning issue |
| No effect fetches or writes a store; component state is form input, focus, open/closed and measured layout. `useDomEffect` is for DOM-only effects; a review rejects a fetch, a store write or a work timer inside it | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each use of `useEffect`, `useLayoutEffect` or `useInsertionEffect` through a named, aliased, default or namespace import of `react` (`local/effect-hook`), everywhere but the `useDomEffect`/`useDomLayoutEffect` wrappers in `ui/useDomEffect.ts`, the primitives each package lists as `effectPrimitives` (`useScreenFlow`, `useAfter`, the pre-boot navigate effect) and `dev/`. It finds hooks by their import from `react`, so it relies on the lint ban on re-exports and aliases of React's state and effect hooks |
| No page singletons: config, the contract service and memoized reads come from `openPage`/`openSession` | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each read of a page-wide accessor that `@obsidion/lint-config` lists (`getConfig`, `useContractServiceContext`, the memoized `oxideTuple` and Savings reads and the rest), through a named, aliased or namespace import (`local/page-singleton`), and each `getInstance` on `ContractService` through any import of the class. Each existing read carries a `-- ZKM-1778` disable |
| A view holds no service handle: the flow it starts reads the wallet or contract service with `readyValue` | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each `useResource(x.wallet)` or `useResource(x.contractService)`, and any alias of `useResource`, through any import of the hook (`local/held-service`). Each existing read carries a `-- ZKM-1852` disable, or `-- ZKM-1625` in the fenced migration |
| Remote values come from a `query`, objects with a lifetime from a `service` (front-core `engine/query.ts`, `engine/service.ts`) | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each use of `resource`, `keyedResource`, `readyValue` and `ON_START` from front-core, and of `createExternalState`, through a named, aliased or namespace import (`local/legacy-read`). Each existing use carries a `-- ZKM-1914` disable |
| Debt disables: each `eslint-disable` names the issue that removes it, and a disable that suppresses nothing fails | lint on every file in web-wallet, front-core and passkey-web, tests and scripts included (`local/tagged-disable`, `reportUnusedDisableDirectives: "error"`). `debt-check` counts the `-- ZKM-<n>` tags per issue and fails when an issue's count rises over the merge base. A tag counts only over a line whose code the slice adds or changes. A tag the slice adds over a line the merge base already had is old debt made visible, and does not count, whatever the rule. A tag the merge base already had over that line counts on both sides, even when the slice edits its comment. Code compares as tokens, so a changed string is changed code. A slice deletes its issue's disables |

A rule in this preamble without an automated check is a gap. Add the check to `@obsidion/lint-config` or `scripts/debt-check.mjs` in the slice that finds it.

Run `eslint --fix`, then `pnpm typecheck`. Never weaken a rule or exclude a migrated file to get it to pass.

**Review findings**
- Every review finding gets a fix or a reasoned reply.
- A stack is done only when no review thread on any of its PRs is unanswered. Check every PR's unreplied threads, not just the new comments.
- Classify a finding before fixing it:
  - a mishap is a one-off mistake: fix that instance;
  - an architectural finding is one of the §11 shapes: fix the shape everywhere, in one change.
- A fix adds a test that fails without it.

**No accidental complexity**
- When a bug class recurs, delete the layer that causes it instead of adding a primitive to patch it.
- Fix findings with what exists: stores, transitions, fields, `db.write`, `bestEffort`.
- If a fix needs a new record type, store or abstraction, stop and report. Declining a finding with reasoning is a valid outcome.
- Do not build an option nothing uses yet, even if the plan names it.
- Handle only cases that can happen. Delete a guard, fallback or error type when you can prove its case cannot happen: by its type, by the store or transition invariant, by every caller, by a platform guarantee (single tab, one task instance) or by the pinned upstream code.
- Keep the handling for cases that do happen: network failures, reorgs, a crash at any await, data from older builds and retired deployments, and anything that could strand funds.
- Errors that end the same way take one path. A task failure goes to the runtime's persisted backoff, with no local retry loop, fallback or error classification of its own.

## Invariants that must survive

These cost real incidents to learn. If your change touches one, preserve it exactly and name it in your report.

**Platform and storage**
- The wallet runs in exactly one tab, because the PXE's OPFS sqlite lock is exclusive and `ActiveTabGate` enforces it. Do not add cross-tab locks, leader election, storage events or reload paths, and you may delete the ones that exist.
- Never IndexedDB for the PXE. Probe OPFS and fall back to memory. Map Safari's "invalid state" error to busy. Every extra OPFS database is one more lock to manage.
- Storage is scoped by rollup, and the PXE store also by custom-node digest. The account namespace is `storageIdFromSecret` (derived from the MSK).
- A write that gates an irreversible step is awaited until it is durable. Examples: the deposit address's "shown" stamp and the pool→slot move commit in one transaction before the address renders; an operation's tx hash and the flow's own record (a link, a burn) commit in one write before `aztecNode.sendTx`. A sync in-memory write alone is not durable.
- Page exits flush queued writes (`leavePage` / `reloadPage`).
- A failed read of a store that can be locked is not an empty store. Never overwrite saved records after a failed load.
- **A cursor or progress marker commits in the same transaction as the records it covers.** Writes that form one fact commit together, in one `db.write`. A persistent store holds committed records only, so a dedupe check (`hasTxHash`, a fire-once event) or a watcher that writes or sends acts on durable state; inside a write, `w.get` reads what that write staged.
- The MSK cache is installed only after it re-derives and matches.

**Operations and the submit boundary**
- There is one durable operation record per user transaction: `local → sent → settled | failed`.
- A record reaches `sent` only once its tx hash is saved, and the hash is saved before the node accepts the transaction (`emitStageStart(Mining)` precedes `aztecNode.sendTx`).
- After submit, ambiguity means the transaction exists: report it as pending, not failed (`TxInFlightError`, `trackSubmission.survived`).
- At boot, hashes are reconciled before anything is failed. A record that never started proving is dropped, not failed.
- Reload and resume behavior is fixed in the operation layer, never per store. Every flow must meet three goals:
  1. show when the tab cannot be closed, without blocking;
  2. show when it can;
  3. after submit, let the user leave or reload and pick up seamlessly.
- One user transaction runs at a time. There is no transaction queue.
- Broadcasts check `landed()` before every attempt and never give up; backoff caps at 1 h.

**SIPA pipeline** (`docs/bridge/sipa-pipeline.md`)
- Every SIPA flavor is one subject: address plus commitment.
- A pass has a fixed request budget: 3 `getLogs` plus 1 Multicall3, whatever the SIPA count. Claim inputs come from the `Deposit` log.
- A `Deposit` is attributed to the SIPA that sent tokens in the same transaction, never by commitment alone. A deposit no tracked SIPA sent is a stray, adopted with one receipt read.
- Each portal has one cursor, with a 128-block reorg overlap. It advances only after every strict write lands. The head is read once per pass, uncached.
- The batched nullifier check runs before any claim. Claims run one at a time, followed by one balance refresh. A record reads `claimed` only once the balance holds it.
- Nothing expires on chain. Bound the work with cursors, never with expiry.
- Benchmarks not to regress: fresh device 1.3 s / 60 RPC; a steady pass is 3 HTTP requests.

**Withdrawals and reorgs**
- One pass carries a record through every phase the chain allows.
- Every patch carries `reorgEpoch`, and stale forward writes are fenced off.
- `delayed` is derived.
- Only receipt evidence fails a mined burn.

**Boot and balance**
- Boot order is the set of `after` declarations: each reader names the milestones it waits for (`firstBalance`, `depositsReplayed`, `movesReplayed`, `oldVersionsRead`, `historyAtHead`), and every wait is bounded.
- The target is an operational app (balance settled, history loaded), not first paint.
- The balance is read first. While the replay runs, show the early figure with the "Syncing deposits" pill and the shimmer.
- The transfer-scan cursor never passes the PXE anchor. Only the first chunk syncs, because each sync wipes note discovery. The balance is read before ingest on every chunk.
- Live-scope balances are written only by the sync coordinator. A write at an older anchor never replaces a newer one.

**Recovery and privacy**
- Everything a fresh device needs must be recoverable from the master secret plus chain data.
- Data the chain can rebuild (history, balances, SIPA observations, withdrawals, cursors) migrates to empty on a new schema version, and the scan refills it. Data it cannot (operations, broadcast jobs, pending registration, hand-out stamps, approvals, contacts, requests, notification state, preferences) is carried forward by its store's migration.

**Generations and migration** (done last, in their own slice)
- A generation is an Aztec runtime. It holds rollups, and each rollup holds one deployment per asset.
- A transition is per portal pair, source portal to destination portal. Each account also has one identity step, which its funds transitions wait on.
- "Current" is four answers, never a date in code. From the chain: whether a portal is frozen, whether the account's L1 record is stale, and which runtime the node needs. From the registry: the scheduled freeze time.
- Each generation has its own account address.
- Only primitive data crosses into another generation's code, with calls both ways.
- A probe that throws means "unknown", never "none".
- Production refuses stub refund circuits.
- Migration records store their coordinates (portal, recipient, asset) and verify them on every pass. Sent operation bytes are stored, because proofs are not deterministic and a re-send must be byte-identical.
- A retired generation's history rebuilds only with its own code, and needs the passkey public key and an archive node.

**Product and copy**
- Copy moves verbatim. Every existing string is human-vetted, so never reword it. New strings for new states are marked proposed.
- CLAUDE.md style applies: "funds", not "money"; US spelling; an undone transaction is "reverted".
- Background work shows in the notification area. Follow the Figma mockups and add no new surfaces.

## Tests

- Unit tests run in node, cover engine logic only (stores, selectors, reducers, pipelines), and use in-memory fakes of the public interfaces.
- Every fake has a contract test that runs the same cases against the real implementation.
- Every test covers a line or branch that no other test covers, or pins an invariant, a migration case, a race or a review fix. Measure it with `vitest --coverage`, and delete tests that add nothing.
- A fake never computes a derived value (a nullifier, address, salt, hash or key) from inputs the test controls and then checks the code against it: that test passes whatever key or input production passes. Stub such values at the boundary, and cover the real derivation once, against the real implementation with a real account.
- Banned:
  - `vi.mock` of `@obsidion/*`, `src/` modules, the design system or the router;
  - tests that read source files;
  - asserting copy text;
  - snapshots;
  - tests that assert a mock or fake behaves as configured;
  - tests that only check the arguments a call received;
  - test files over 600 lines.
- When you convert a module, delete its mock-mirroring tests and replace them at the engine layer. Never patch them to pass.
- The e2e journeys are the safety net. Run the ones the slice touches, and never change their assertions to make them pass.
- Run each e2e journey in its own in-process E2E world: `packages/web-wallet/scripts/run_test.sh e2e/<spec>`, after `./bootstrap.sh` (or `make wallet-dist`) builds the world snapshot and the wallet (`docs/conventions/test-all.md`). A journey against the shared sandbox needs one: if none answers, start it with `pnpm sandbox:up` and stop it afterwards with `pnpm sandbox:down`. Never skip an e2e run.

## Process

- **Self-review against the four recurring shapes** in §11 of the rewrite plan, before you report. They are: engine state fed by React or timing, progress saved apart from what it covers, transitions spread across methods, and holds or waits that outlive an abort. Use the primitive for each (inputs given when a store is built, `db.write`, one `<record>Transition` per record, `within`); never patch the instance. Follow §11's naming rules for anything new. List any instance outside your scope in the report.

- Work in the slice's worktree under `.claude/worktrees/`, and keep the main checkout on `main`.
- Each PR in the stack deletes the old path it replaces. No old and new paths coexist past the stack.
- Before pushing, run `pnpm typecheck` (types, lint and format) for the touched packages, `npx vitest run` for the touched suites, and `pnpm graph:check`. Rebase on `origin/main` first.
- Before pushing, run `node scripts/debt-check.mjs` and fix every hit, including in files not on the lint lists. CI fails on any hit.
- PRs are drafts (`gh pr create --draft`).
- Rewrite the CLAUDE.md sections your change invalidates, in the same PR.

**Slice scope and size**
- A slice removes one shared layer, or finishes removing one, such as `IStorageAdapter`, `walletStorage`'s synchronous copy, module state or the `session()` accessor. It does not convert one domain while that layer stays alive for the others.
- The slice order is the "Roadmap after ZKM-1631" document in the refactor's Linear project. It replaces the domain-by-domain order in §10 of the rewrite plan.
- A slice has at most about 8 PRs. Split a larger scope into two slices.
- Three numbers are measured at the slice's start and end, and each must fall: the legacy store count from `scripts/store-map.mjs`, the open issues in the refactor's Linear project (sub-issues included, counted before the slice's PR sub-issues exist and after they close), and app source without `storageMigrations/`, from `scripts/slice-loc.mjs`. A slice that would raise one needs the owner's sign-off before it starts, and the slice plan records the reason.
- Storage migrations, the code that reads or moves an older build's stored data, live under a `storageMigrations/` directory in their package. Each file there states its removal condition, and `slice-loc` counts the directory apart from app source. The v5→v6 rollup migration is separate: it stays where it is, fenced for the generations slice.
- A slice opens a new issue only if it closes at least as many existing ones.

**Before a PR opens**
- Audit its diff against this preamble twice: one Claude pass and one read-only Codex pass. Fix each real finding, or record in the PR why it stands.
- The PR body is short and has no size tables. It says what changes in plain sentences.
- The body then has `### Behavior changes` if any, `### Leaves` (the debt it leaves and what removes it) and a one-sentence `### Verified`.
- The body ends with a collapsed Terms block copied from the refactor glossary.
- Each PR has a diagram and its own Linear sub-issue of the slice issue.
- The slice keeps a debt ledger (what each PR leaves and which PR removes it), synced to the slice's Linear plan on the day it changes.

## Report back with

1. What changed, per PR.
2. LOC delta for source, `storageMigrations/` and tests separately, from `scripts/slice-loc.mjs`, and the legacy store count and open issue count at the slice's start and end.
3. Every invariant above your change touched, and how it is preserved.
4. Any behavior change. It must match one the task approves; otherwise you should have stopped.
5. What failed or was not run, with the output.
6. The `debt-check` output (zero hits, or each `debt-check-ignore` with its reason), and any check this slice added.
