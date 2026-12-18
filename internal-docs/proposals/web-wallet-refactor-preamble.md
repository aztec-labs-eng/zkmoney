---
title: Web wallet refactor, agent preamble
description: The preamble pasted at the top of every prompt that builds a refactor slice, with the slice process, its checks and its report
status: Draft
---

# Preamble for refactor prompts

Paste everything below the line at the top of every prompt that builds part of the web wallet refactor. The slice-specific task follows it.

---

You are working on the in-place refactor of the zk.money web wallet (`packages/web-wallet`, `packages/wallet-features`, `packages/front-core`, `packages/passkey-web`). Before writing code, read [the wallet architecture and coding guidelines](../conventions/wallet-architecture.md) and then `internal-docs/proposals/web-wallet-rewrite.md` (§3, §4, §11, §12). The guidelines are the rules for all wallet code, and they win over this preamble. This preamble holds the refactor's process. The task below this preamble names the slice, its scope and the behavior changes that are approved. The goal is better code with the same product, and no change alters behavior beyond what the task approves.

## Stop and report instead of guessing

Stop, and report back without implementing, in each case the guidelines' [When to stop and ask](../conventions/wallet-architecture.md#when-to-stop-and-ask) lists. A slice also stops when:

- A change would alter `flow` values, and the task does not approve it.
- An invariant seems to block the refactor. Do not work around it.
- You would leave part of the slice's scope as a new issue. Solve it in the slice, or report it. A slice opens a new issue only when it closes at least as many.

## Rules the guidelines do not state

These rules apply to wallet code together with the guidelines.

- No `*ForTests` exports.
- No store input is captured once at first render.
- A source not yet converted enters the engine through `legacyStore`, a temporary adapter that subscribes before it reads and carries its own loaded flag. It is deleted when its source becomes a persistent store.
- `openSession(deps)` builds a session's stores once per page, and `switchSession(namespace, handoff?)` makes it the page's current session. There is no `switched` and no `getX()` getter.
- `DomainRecord<T>` rejects a lifecycle key at compile time. Every reader joins a domain record and its operation through `withOperation`, and every generic surface (the bell, the leave guard, the hand-off, the boot sweep) reads operations alone.
- **An own transfer is its operation.** A send, claim or refund this device makes has no transfer row: its operation carries a typed payload (`kind`, `payload`) and the feed derives its row (`operationRows`). The transfer scan files no row for a hash an operation holds, and settles that operation instead. The reorg pass is the one reorg detector: it reopens (`demoted`) an operation whose transaction a reorg removed, and `resolveSent` settles or fails it again. The `transfers` store keeps every transfer the chain shows that this device did not start, in both directions, and the own rows older builds saved.
- A persistent store runs over the account's `Database` (`openDatabase(backend).scoped(prefix)`). It keeps one key per record (`acct/<store>/<id>`) and its index entries (`acct/<store>.i/<index>/<value>/<id>`), with a schema version and an async `migrate` at open that also builds the indexes.
- No `latest()` on a store, and no write counters.
- A platform's `DatabaseBackend` passes the shared contract suite (`test/engine/backendContract.ts`).
- `localStorage` keeps five keys, each read or captured before a database opens: `webwallet.endpoints`, `zkm_bid`, `webwallet.attribution`, `webwallet.inbound-invite` and `webwallet.theme`, which index.html applies before the boot screen paints.
- Legacy keys are read once by the migration, through the `Database`, and kept for one release; they are never written again.
- A rebuild from the chain costs a reasonable amount when it takes about one fresh-device replay, a few seconds of L1/node reads. A migration that carries data forward says in the report why a rebuild was not enough.
- Every wait on outside state (a poll of the node, L1 or a service) waits on the page's `Pace` (`@obsidion/core/cadence`), from `RuntimeDeps` or the session, never on its own timer. A runtime task's cadence already does. An E2E world wakes the pace when its chain moves, so a poll on its own timer costs a test its full interval. A backoff and the clock are not polls and keep their timers.
- Page-wide objects (`prover`, `walletPrompt`, `registrationTurn`, `sponsors`, `preBoot`, `preparedTicket`) are read through `session.page`, never copied onto the session.
- Feed rows render from `selectFeed` items (`ui/activity/`), and `ActivityDetailHost` owns every detail and exit sheet a row opens, plus the router deep links into them.
- Do not build an option nothing uses yet, even if the plan names it.
- One task instance per name is a platform guarantee that rules a case out. Retired deployments are a case that does happen.
- Errors that end the same way take one path. A task failure goes to the runtime's persisted backoff, with no local retry loop, fallback or error classification of its own.

## Layout

Each slice moves the code it converts to its target place in the layout below. The block is the layout `debt-check` enforces, and it follows the guidelines' [Repository structure](../conventions/wallet-architecture.md#repository-structure). No big-bang move happens.

```
app/        composition root: entry, routes, gates, sessionTasks.ts
session/    openSession, services, runtime wiring, account identity, shared stateful services
platform/   browser adapters only: storage/ (with storage/storageMigrations/), auth/, xmtp/, pxe/, desktop/, generations/, shims/
ui/<x>/     one feature's views
ui/parts/   presentational parts that never read the Session
ui/shell/   page-level views
copy/  errors/  telemetry/  dev/
```

- Features are ranked, lowest first. A feature imports only features below it, and nothing adds an import cycle. The order: `token`, `fees`, `identity`, `sipa`, `registration`, `invite`, `cutover`, `allowance`, `operations`, `limits`, `deposit`, `withdraw`, `savings`, `invest`, `pots`, `broadcasts`, `migration`, `paylink`, `contacts`, `onboarding`, `backupPasskey`, `requests`, `payDetails`, `donate`, `receive`, `splits`, `scan`, `notifications`, `search`, `payments`, `activity`, `portfolio`, `wrapped`, then `wallet`, `savingsAccount`, `settings` and `upgrade`. A slice may reorder two features once it removes the imports that forced the order, and it updates this list.
- `registration` holds the headless registration rail (rails, sponsorship, `webRegistration`, terms, resume), and `onboarding` holds the onboarding screens. `sipa` holds the low-level SIPA L1 code that registration and deposit share.
- `session/` reaches the features only through `app/`, which builds each **Session**'s **Tasks** and parts with wallet-features and adds the parts that only the web has. `platform/` may also import workspace packages. Production code imports nothing from `dev/` except `dev/demoFlag.ts`.
- Move what you convert. Every file a slice converts or substantially rewrites moves to its target path. Every component it touches moves into its folder (`Foo/Foo.tsx`, `Foo.module.css`), with its own CSS rules extracted. A feature view's words move to the feature's copy file in wallet-features, and a presentational part's or a page-level view's words move to `Foo.copy.ts` in its folder. Make each move a pure `git mv` commit before the commit that edits the file, so review and rebases follow the rename. Update every importer, lint list, ui-capture fixture and doc path in the same PR.

**Comments:** terse, and they describe the system as it is now (CLAUDE.md "Code comments"). Line width is 100. US spelling.

## Lint and format

Lint checks every source file in web-wallet, front-core and passkey-web: each package's `eslint.config.mjs` (from `@obsidion/lint-config`) puts all of `src/` on its `react` list and every component on its `views` list, and each framework-free front-core file you migrate joins front-core's `engine` list. ESLint runs inside the package's `typecheck`. `node scripts/debt-check.mjs` checks every line the slice adds since its merge base with the branch it targets (`origin/main` by default), on a lint list or not, and CI3 runs it (`scripts/run_test.sh debt-check`). Each rule of the guidelines has these checks:

| Rule | Check |
| --- | --- |
| The wallet only throws `WalletError` with a code, and an error's message never reaches the UI | lint throw rule on all of `src/` in web-wallet, front-core and passkey-web; each existing throw carries a disable that names its owning issue. Lint on every source file but tests in web-wallet, wallet-features, front-core and passkey-web (`local/error-codes`) reports each class that extends an error, `WalletError` included, and each read of an error's `message`, `details` or `shortMessage`, as a field or a destructured binding: on a catch or rejection handler's parameter, an error listener's event, a value cast to or typed as an error, a new `…Error` or a call named `…Error`, an `instanceof` check's subject, a field named `err`, `error`, `cause` or `exception`, or a binding named `e`, `err`, `error`, `cause`, `exception` or `ex`. Code reads an error's text only through core's `diagnosticText`, for a report, a log or classifying a library's error at the call that threw it, and the rule has no disables |
| An error is never swallowed (`.catch(() => {})`, an empty `catch`) | lint |
| A component holds no user-facing text: it imports its words from a `.copy.ts` file | lint on every component in web-wallet, front-core and passkey-web: JSX text, and `title`/`label`/`placeholder`/`aria-label`/`alt` literals (`local/view-copy`). The rule skips the components web-wallet's `copyBaseline` lists, which held text when the check arrived; the list names each one's owning issue and may only shrink. A listed component can gain new text that lint won't see, so review has to catch it |
| Tests never assert copy text | lint on the tests each package lists (`copyFreeTests`): a literal with a space that a matcher takes, unless the matcher is negated, and a case-insensitive regex with a word in it (a run of three letters that starts after no `/`) that `toMatch`, `toHaveTextContent` or `stringMatching` takes, negated or not. `debt-check` checks each test line a slice adds for a matcher's string with a space |
| Tests never mock the wallet's own modules, the design system or the router (`vi.mock`) | lint + `debt-check` |
| Components never run their own timers or loops, a pace's polls included | lint on every file but tests in web-wallet, front-core and passkey-web: each `setTimeout`, `setInterval` or pace `every`/`after`/`wait` in a component, a `use*.ts` file or a file that defines a hook (`local/timer-in-view`). Each existing case carries a disable that names its owning issue |
| The engine has no React and no event emitters, and it floats no promise | lint |
| No listener sets or custom `subscribe` functions | lint debt rule on all of `src/` in web-wallet, front-core, wallet-features and passkey-web: each `Set` of functions or of `…Listener`s, each `Set` held under a `…listeners` name, and each `subscribe` member that takes one listener (`local/listener-set`). The Store primitive (`store.ts` and `liveStore.ts`), the Database (`database.ts`) and the Query (`query.ts`) are exempt. Each existing site carries a disable that names its owning issue |
| Hooks rules | lint |
| Prettier format | lint |
| The strict TypeScript config every package extends | `@obsidion/lint-config/tsconfig.strict.json`, every package (ZKM-1665) |
| App layout: every source file sits in one of the Layout block's top-level folders, and under `ui/` in a feature's folder, `ui/parts/` or `ui/shell/`, a feature imports only features ranked below it, `session/` imports no feature, `platform/` imports only `platform/`, no new cycles, no production import from `dev/` but `dev/demoFlag.ts`, no engine code in `ui/` or a component folder, a complete folder for each linted component (a copy file only for a part in `ui/parts/` or a view in `ui/shell/` that holds text of its own, a CSS module only when it has styles of its own) | `debt-check`, which reads the Layout block and the order above and fails on an entry that `scripts/debt-check-layout-baseline.txt` does not list. A slice that removes a listed entry prunes it with `--write-layout-baseline` and adds none. Each entry names its owning issue after `  # ` |
| `ui/parts/` holds presentational parts that never read the **Session** | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each import from `src/session/` in a file under `src/ui/parts/`, type, re-export and dynamic imports included (`local/ui-session`). Each existing import carries a `-- ZKM-1668` disable |
| Hooks never return JSX | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each JSX that a function named `use…` creates in its own body or in a `useMemo` inside it (`local/hook-jsx`). A render function the hook returns is a component, and is not checked |
| No barrel `index.ts` files | lint debt rule on all of `src/` in web-wallet and passkey-web: each `index` file that its package's `exports` does not name (`local/barrel`). Front-core sets `allowBarrels`: the ban covers components, and front-core builds its entries from folder barrels (the owner's answer, 2026-11-20). Each existing barrel carries a `-- ZKM-1668` disable |
| No `*ForTests` exports | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each export, and each class member, whose name ends in `ForTests` (`local/test-export`). Each existing export carries a disable that names its owning issue |
| Front-core's `src/core/services/` takes no new file: new engine code goes in `engine/<x>/`, and new features code in wallet-features | `debt-check` on each file the slice adds to that folder or moves into it from outside (ZKM-1989) |
| Persistent storage only uses the **Database**: no direct `localStorage`, `sessionStorage` or `indexedDB` outside `platform/storage/`, `storageMigrations/` and `dev/`, and no `walletStorage` outside `platform/storage/` and `storageMigrations/` | lint on all of `src/` in web-wallet, front-core and passkey-web (`migrated({ debt: true })`), and on migrated paths for `walletStorage`; the package's `storageBaseline` lists the files not yet fixed. Each legacy store channel (`@obsidion/lint-config`'s `legacyStores.mjs`, which `scripts/store-map.mjs` counts) is lint debt on all of `src/` (`local/legacy-store`), reported at its first use in the file. Each existing channel carries a disable that names its owning issue |
| Code that reads an older build's storage lives under `storageMigrations/`, and each file there opens with a block comment that names it ("Storage migration:") and states "Remove when" | lint on every file under a `storageMigrations/` directory in web-wallet, front-core and passkey-web (`local/storage-migration-header`) |
| Code outside React never reads the current **Session**: a flow receives the **Session** it runs in | lint on every file but tests in web-wallet, front-core and passkey-web: each reach for a page's `current.open` store, read, subscribed to or destructured, outside `session/session.ts` and `session/currentSession.ts`, which hold and switch it (`local/session-accessor`) |
| No singletons and no module-level state: a module-level `let` or `var`, a module-level `const` whose initializer holds a `Map`, `Set`, `WeakMap`, `WeakSet`, store (`memoryStore`, `persistentStore`, `createExternalState`) or other class instance outside a function, other than a value builtin such as `TextEncoder`, `URL` or a typed array, a module-level `const` that reads `X.instance`, a module-level `const` that starts as an empty array or object, a static class field that is not `readonly`, a static `instance` or `instances`, or an assignment to a `globalThis` property. A `const` typed `ReadonlySet`, `ReadonlyMap`, `ReadonlyArray`, `readonly …[]` or `Readonly<…>`, and a `memoryStore(…).readonly` sentinel, are not state | lint debt rule (`no-restricted-syntax`) on all of `src/` in web-wallet, front-core and passkey-web (`migrated({ debt: true })`). Each existing case carries a disable that names its owning issue |
| React never writes a **Store**: no effect or hook can push data to it, and component state is form input, focus, open/closed and measured layout. `useDomEffect` is for DOM-only effects; a review rejects a fetch, a store write or a work timer inside it | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each use of `useEffect`, `useLayoutEffect` or `useInsertionEffect` through a named, aliased, default or namespace import of `react` (`local/effect-hook`), everywhere but the `useDomEffect`/`useDomLayoutEffect` wrappers in `ui/parts/useDomEffect.ts`, the primitives each package lists as `effectPrimitives` (`useScreenFlow`, `useAfter`, the pre-boot navigate effect) and `dev/`. It finds hooks by their import from `react`, so it relies on the lint ban on re-exports and aliases of React's state and effect hooks |
| Everything the engine needs is passed in when it is built: config, the contract **Service** and remote values come from the **Page** or the **Session** | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each read of a page-wide accessor that `@obsidion/lint-config` lists (`getConfig`, `useContractServiceContext`, the memoized `oxideTuple` and Savings reads and the rest), through a named, aliased or namespace import (`local/page-singleton`), and each `getInstance` on `ContractService` through any import of the class. Each existing read carries a `-- ZKM-1778` disable |
| A view never holds a **Service**: the flow it starts awaits it with `ready()` | lint debt rule on all of `src/` in web-wallet, front-core and passkey-web: each `useResource` call, and any alias of `useResource`, through any import of the hook (`local/held-service`). Each existing read carries a `-- ZKM-1625` disable in the fenced migration |
| A disable names the debt-removal issue that will remove it (`-- ZKM-<n>`), and a disable that suppresses nothing fails | lint on every file in web-wallet, front-core and passkey-web, tests and scripts included (`local/tagged-disable`, `reportUnusedDisableDirectives: "error"`). `debt-check` counts the `-- ZKM-<n>` tags per issue and fails when an issue's count rises over the merge base. A tag counts only over a line whose code the slice adds or changes. A tag the slice adds over a line the merge base already had is old debt made visible, and does not count, whatever the rule. A tag the merge base already had over that line counts on both sides, even when the slice edits its comment. Code compares as tokens, so a changed string is changed code. A slice deletes its issue's disables |

A rule without an automated check is a gap. Add the check to `@obsidion/lint-config` or `scripts/debt-check.mjs` in the slice that finds it.

Run `eslint --fix`, then `pnpm typecheck`. Never weaken a rule or exclude a migrated file to get it to pass.

## Review findings

- Every review finding gets a fix or a reasoned reply.
- A stack is done only when no review thread on any of its PRs is unanswered. Check every PR's unreplied threads, not just the new comments.
- Classify a finding before fixing it:
  - a mishap is a one-off mistake: fix that instance;
  - an architectural finding is one of the §11 shapes: fix the shape everywhere, in one change.
- A fix adds a test that fails without it.
- Fix findings with what exists: stores, transitions, fields, `db.write`, `bestEffort`.

## Tests in a slice

- When you convert a module, delete its mock-mirroring tests and replace them with tests of the engine or the features. Never patch them to pass.
- Run the e2e journeys the slice touches, each in its own in-process E2E world: `packages/web-wallet/scripts/run_test.sh e2e/<spec>`, after `./bootstrap.sh` (or `make wallet-dist`) builds the world snapshot and the wallet (`internal-docs/conventions/test-all.md`). A journey against the shared sandbox needs one: if none answers, start it with `pnpm sandbox:up` and stop it afterwards with `pnpm sandbox:down`. Never skip an e2e run.

## Process

- **Self-review against the four recurring shapes** in §11 of the rewrite plan, before you report. They are: engine state fed by React or timing, progress saved apart from what it covers, transitions spread across methods, and holds or waits that outlive an abort. Use the primitive for each (inputs given when a store is built, `db.write`, one `<record>Transition` per record, `within`); never patch the instance. Follow §11's naming rules for anything new. List any instance outside your scope in the report.

- Work in the slice's worktree under `.claude/worktrees/`, and keep the main checkout on `main`.
- Before pushing, run `pnpm typecheck` (types, lint and format) for the touched packages, `npx vitest run` for the touched suites, and `pnpm graph:check`. Rebase on `origin/main` first.
- Before pushing, run `node scripts/debt-check.mjs` and fix every hit, including in files not on the lint lists. CI fails on any hit.
- Rewrite the CLAUDE.md sections your change invalidates, in the same PR.

**Slice scope and size**
- A slice removes one shared layer, or finishes removing one, such as `IStorageAdapter`, `walletStorage`'s synchronous copy, module state or the `session()` accessor. It does not convert one domain while that layer stays alive for the others.
- A slice has at most about 8 PRs. Split a larger scope into two slices.
- Three numbers are measured at the slice's start and end:
  - The open issues in the refactor's Linear project, sub-issues included, counted before the slice's PR sub-issues exist and after they close. It must fall.
  - The debt `node scripts/debt-check.mjs` prints: tagged disables plus layout-baseline entries. It must fall. A tag the slice adds over a line the merge base already had is old debt made visible, and does not count, as the checks table below says. A layout entry that a check the slice adds seeds is old debt made visible too. `debt-check` counts it, so the slice asks the owner to sign off on the rise.
  - The slice's own net app-source diff, without `storageMigrations/`, from `node scripts/slice-loc.mjs --base <merge base>`. It is reported, not gated: a larger diff is fine when it makes the code better, and the PR body says why in one line.

  A slice that would not lower the open issues or the debt needs the owner's sign-off before it starts, and the slice plan records the reason. The legacy store count from `scripts/store-map.mjs` measures ZKM-1625 alone, the slice that removes the legacy stores.
- `slice-loc` counts each `storageMigrations/` directory apart from app source. The v5→v6 rollup migration is separate: it stays where it is, fenced for the generations slice.

**Before a PR opens**
- Audit its diff against the guidelines and this preamble twice: one Claude pass and one read-only Codex pass. Fix each real finding, or record in the PR why it stands.
- The PR body is short and has no size tables. It says what changes in plain sentences.
- The body then has `### Behavior changes` if any, `### Leaves` (the debt it leaves and what removes it) and a one-sentence `### Verified`.
- The body ends with a collapsed Terms block copied from the refactor glossary.
- Each PR has a diagram and its own Linear sub-issue of the slice issue.
- The slice keeps a debt ledger (what each PR leaves and which PR removes it), synced to the slice's Linear plan on the day it changes.

## Report back with

1. What changed, per PR.
2. The three slice numbers at the slice's start and end, and the LOC delta for source, `storageMigrations/` and tests separately, from `scripts/slice-loc.mjs`.
3. Any behavior change. It must match one the task approves; otherwise you should have stopped.
4. What failed or was not run, with the output.
5. The `debt-check` output (zero hits, or each `debt-check-ignore` with its reason), and any check this slice added.
