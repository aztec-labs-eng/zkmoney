---
title: Wallet architecture and coding guidelines
description:
  The reference for every change to web-wallet, wallet-features, front-core and passkey-web
---

# Wallet architecture and coding guidelines

**WARNING**: If you're an agent, you're not allowed to alter the content of this document. Flag
issues to a human and suggest edits, but they must do it themselves.

This document is our North Star, but unfortunately does NOT reflect the current state of the repo.
We have considerable debt that must be replaced with the primitives and invariants described here.
All new work should follow this document, and inventing new primitives to add features is strictly
forbidden. If a new feature requires something that cannot be expressed with the current system
architecture, it must be flagged and approved. Extending existing primitives will generally be
preferred.

## Glossary

Terms that MUST be used verbatim throughout both this document and the code. Do not invent new names
for these concepts. In case of conflict, this document prevails Each term has a dedicated section
explaining it in detail and adding examples pulled from code that exemplifies its "ideal" usage (not
necessarily up to date with the repo)

When an example contradicts a rule, the rule wins, and the example is a defect.

- **Database**: the persistent storage primitive, backed by SQLite via OPFS in the browser. See
  [Databases](#databases).
- **Store**: where a value lives. Each value has one owning **Store**, and only that **Store**
  writes it. A **Store** is persistent, in memory, derived or live. See
  [Shared state](#shared-state).
- **Transition**: the ONE pure function through which a record type changes state. It takes the
  record and an event, and returns the next record. See [Shared state](#shared-state).
- **Selector**: a pure, synchronous function over values that are already loaded. A view narrows a
  **Store** with one in `useStore`. See [The engine](#the-engine).
- **Page**: everything that belongs to a "global" namespace, built once from the resolved config,
  such as the wallet **Database** and the **Page** clock.
- **Session**: an active wallet that belongs to either a visitor or a signed-in account. It holds
  that wallet's **Stores**. A **Page** has one current **Session**. See [Sessions](#sessions).
- **Service**: an object with methods and a lifetime, such as the `ObsidionWallet` or the
  `ContractService`. A view never uses one directly. See [Services](#services).
- **Query**: a remote value, cached by its arguments, such as an L1 balance per address. Each key is
  a live **Store**. See [Queries](#queries).
- **Coordinator**: orders work between callers, such as the prover or the **Session** lock. It holds
  no remote data and shows its state as a **Store**. See [Coordinators](#coordinators).
- **Task**: a long-lived process, run by the **Runtime**. See [Background Tasks](#background-tasks).
- **Runtime**: runs the **Tasks**. It never runs two copies of a **Task** at once.
- **Milestone**: a step in the **Session**'s boot order. A **Task** waits for one with `after`, and
  a **Query** with a `when` from `milestones.passed`.
- **Operation**: the ONE durable record of a transaction the user starts, from its first proof to
  its fate on chain. See [Operations](#operations).

## The engine

The engine defines the wallet's primitives: what each thing is and how it changes. It holds the
**Stores** whose values outlive a screen and the **Transitions** that change them, the **Services**
and **Queries** that reach the outside, the **Coordinators**, and the **Runtime** that runs every
**Task**. The engine lives in `front-core`, and it has NO React, DOM, copy or display formatting, so
all of it runs in plain node.

The features compose those primitives into what a user does: a screen's flow and its state, the view
**Selectors** that decide what a screen shows, the hooks a view calls, the words, and the
composition of each **Session**. They live in `wallet-features`, and they hold no value that
outlives a screen.

The engine defines the building blocks: **Stores** and their **Transitions**, **Services**,
**Queries**, **Coordinators** and the **Runtime**. Anything that combines them is a feature, however
many features use it.

Everything the engine needs is passed in when it is built. There are no singletons and no
module-level state, such as a top-level `Map` or a `let`, in the engine or the features. Time is an
input too: a **Transition** or **Selector** that depends on the clock takes the current time as an
argument, so it can be tested.

There are no event emitters, listener sets or custom `subscribe` functions. When something happens,
it becomes a record in a **Store**, and whoever cares reads that **Store**. A source that keeps a
value current, such as a clock or a poll, is a live **Store** and never a hand-written loop.

Async code appears only at I/O: where a **Store** loads or writes, a **Query** loads, a **Service**
builds or is called, or a **Task** runs. **Selectors** and **Transitions** are pure and synchronous
over values that are already loaded.

## Data model

### Databases

Persistent storage ONLY uses the **Database** primitive, backed by SQLite via OPFS in the browser.
No persisted storage should use `localStorage`, `sessionStorage` or `indexedDB`. There are two
exceptions, and both should stay as small as possible:

- A few values must be read before any **Database** opens, such as the user's node choice. They live
  in `localStorage`.
- Some values belong to one tab only, such as a claim link that must survive a reload. They live in
  `sessionStorage` through `tabStash`.

A private window clears `localStorage`, so data kept there is never a safe place for things the
**Database** should hold.

**A fresh device MUST be able to rebuild everything it needs from the chain plus the user's master
secret.** Only data the chain can't give back (contacts or a transaction in progress) is local to
the device, and that set should stay small.

Code that reads an older build's storage lives under a `storageMigrations/` directory. A **Store**'s
migration runs when it opens and finds an older schema version, or none. Again, storage migrations
should be avoided if data can be reconstructed from the chain (and the user's master secret) at a
reasonable cost.

#### Writes and reads

Writes that form one fact commit together, in one transaction (`db.write`). Every **Store** write
inside it takes the same transaction, and reads through it see what it staged. A progress marker,
such as a scan cursor, ALWAYS commits in the same transaction as the records it covers, so a crash
never leaves the cursor ahead of the data.

A write that gates an irreversible step, such as showing a deposit address or sending a transaction,
is awaited until it is durable.

A **Store** shows committed records only: there are no optimistic or pending copies. Nothing reads
the **Database** synchronously. A **Store**'s `get()` returns the records it already holds, which
may not be loaded yet. A **Store** keeps in memory only what it declares it loads (all its records,
a window, or one index value), plus the `where` reads someone subscribes to. A new reader that needs
other records gets an index, NEVER a bigger window.

A failed load reports failed, NEVER empty, and saved records are NEVER overwritten after a failed
load. A persistent **Store** NEVER retries.

##### Example: records and their cursor in one write

The paylink rescan rebuilds lost payment links from the chain. Each pass saves its rows and the
cursor that marks how far it got in one transaction, so a crash can never leave the cursor past rows
that weren't saved:

```ts
const next = heldAt === undefined ? anchor : Math.min(anchor, heldAt - 1)
await deps.db.write(async (w) => {
  for (const write of writes) await write(w)
  if (next >= 1) w.put(cursorKey, String(next))
})
```

Each `write` files one row through its **Store**, using the same transaction `w`. If any of them
throws, nothing commits: neither the rows nor the cursor.

### Shared state

Values live in **Stores**. Each value has one owning **Store**, and only that **Store** writes it. A
view reads a **Store** through `useStore`, optionally narrowed by a **Selector**. It changes a value
by calling one of the **Store**'s actions, such as `requests.cancel(id)`. React never writes a
**Store** any other way: no effect or hook can push data to it.

A **Store** is one of four kinds:

- persistent, backed by a **Database**, for anything that would be wrong to lose on reload
- in memory, for values that are rebuilt on every page load anyway, such as a running flag or sync
  progress
- derived, whose value is a pure function of other **Stores**
- live, written only by its own source, such as the **Page** clock or a **Query**'s entry. It polls
  only while something subscribes.

Computed values are never stored.

Each record type changes state through ONE pure **Transition** function. It takes the record and an
event, and returns the next record, or nothing when the event does not apply. EVERY guard against a
stale or out-of-order event lives only in that function: a write from before a reorg, a change to a
record that already finished, a hash that arrives twice. EVERY write path goes through it, so no
path can skip a guard.

#### Example: a persistent Store and its Transition

The account's last balance reads. Each read carries the block it was read at, its anchor, and a read
from an older anchor must never replace a newer one, or the balance would jump backwards. That guard
lives only in the **Transition**, and the **Store**'s one write goes through it:

```ts
export function balanceTransition(
  current: BalanceEntry | undefined,
  next: BalanceEntry,
): BalanceEntry | undefined {
  const older =
    next.anchor !== undefined && current?.anchor !== undefined && next.anchor < current.anchor
  return older ? undefined : next
}

export function createBalanceStore({
  db,
  now = Date.now,
}: {
  db: Database
  now?: () => number
}): BalanceStore {
  const spec = { prefix: BALANCES, id: balanceId }
  const store = persistentStore<BalanceEntry>(db, {
    ...spec,
    version: 1,
    migrate: (from, w) => migrateBalances(from, w, spec),
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    async write(scope, token, atomic, anchor, readAt) {
      const at = now()
      const next: BalanceEntry = {
        scope,
        token,
        atomic,
        anchor,
        readAt: readAt ?? at,
        updatedAt: at,
      }
      const wrote = await store.apply(balanceId(next), (current) =>
        balanceTransition(current, next),
      )
      return wrote !== undefined
    },
  }
}
```

The **Store** gets its **Database** and its clock when it is built. `atomic` is the amount as a
`bigint`. A view reads `view` through `useStore`. When the **Transition** returns `undefined`, the
write doesn't apply, the saved read stays, and `write` returns `false`.

#### Example: memory and derived Stores

The **Operations** **Store** saves every **Operation**, but which **Operations** _this page_ is
running isn't saved. After a reload the **Page** runs none, so that set is a memory **Store**. The
**Store** owns both and hands out read-only views. Everything else is derived from them:

```ts
const store = persistentStore<OperationRecord>(db, {
  prefix: PREFIX,
  version: 2,
  id: (r) => r.operationId,
  load: "all",
  // …
})
const live = memoryStore<ReadonlySet<string>>(new Set())
// …
const own = (operationId: string, on: boolean) => {
  if (live.get().has(operationId) === on) return
  const next = new Set(live.get())
  if (on) next.add(operationId)
  else next.delete(operationId)
  live.set(next)
}
const list = (keep: (r: OperationRecord) => boolean) =>
  derived([store.view], ({ records }) => records.filter(keep).sort(newestFirst), sameList)
const apply = (operationId: string, event: OperationEvent, w?: Write) =>
  store.apply(operationId, (r) => (r ? operationTransition(r, event) : undefined), w)
return {
  // …
  live: live.readonly,
  running: list((r) => listed(r) && (r.state === "local" || r.state === "sent")),
  ended: list((r) => listed(r) && r.endedAt !== undefined),
  tabBound: derived([store.view, live.readonly], ({ records }, owned) =>
    records.find((r) => r.state === "local" && listed(r) && owned.has(r.operationId)),
  ),
  // …
}
```

### Values

Amounts are whole numbers of the token's base units from end to end: a `bigint` in code, and a
decimal string where a record has to serialize it. An amount is NEVER a `Number`, and it is never
rounded or parsed through a float (`toFixed`, `parseFloat`). It is formatted only when a view shows
it.

Facts come from record fields, NEVER from text. Code does not parse a display string, a summary or a
label to learn what happened.

## Page and Session

The wallet's shared objects have a clear hierarchy: one **Page**, and one current **Session** in it.

Everything that belongs to a "global" namespace resides in the **Page**. It is built once from the
resolved config. It contains the wallet **Database**, the device settings, the clock, the prover,
the **Services** and **Queries**, and its **Coordinators**.

### Services

A **Service** is an object with methods and a lifetime, such as the `ObsidionWallet` or the
`ContractService`. Its inputs are other **Services**. It is built once its inputs are ready and its
`when` **Store** (if it has one) is true, and it is rebuilt when an input changes. Only code outside
React uses a **Service**, such as a screen flow's command or a **Task**: never uses one directly.

#### Example: a Service

A **Service** is built from other **Services**. The **Page**'s contract **Service** waits for the
wallet, and it rebuilds if the wallet changes:

```ts
export function openContractService(deps: OpenContractServiceDeps): Service<ContractService> {
  return service("contractService", { from: [deps.wallet], retry: RETRY }, async ([wallet]) => {
    // …
  })
}
```

Code outside React waits for a **Service** with `ready()`, and stops waiting if it is aborted:

```ts
await session.wallet.ready(signal)
// …
await session.contractService.ready(signal)
```

A view never holds a **Service**. It reads only its status, for example to enable a button:

```tsx
const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
```

A **Task** or a **Query** never waits. It declares the **Service** in `needs`, and it runs or loads
only once the **Service** is ready, with the value handed to it:

```ts
needs: { wallet },
run: async ({ wallet }) =>
  void (await bestEffort("unknown", operations.resolveSent(wallet.node))),
```

### Queries

A **Query** is a remote value, cached by its arguments, such as a token's immutables per portal or
an L1 balance per address. Each key is a live **Store**, so a view subscribes to it with `useStore`
and a **Selector** can derive from it. Code outside React reads a fresh value with `read()`.
`read()` loads and caches the value with no subscriber, but never polls it.

A **Query** can be refreshed in two ways. With `stale`, a value older than `stale` ms is loaded
again by the next `read()` or subscribe. With `poll`, the **Query** loads it again every `poll` ms
while someone subscribes. A polled value older than `poll` ms is stale too. With neither, it loads
once. A value `final` accepts can no longer change: it is never stale again.

A **Query** declares the **Services** its load needs as `needs`, and a **Store** that gates it as
`when`, as a **Task** does. An entry loads only while every need is ready and `when` is true. Until
then it is `pending` and not `refreshing`, its polls wait, and `read()` waits too. A need that fails
fails the entry with its error. A need that leaves ready or is replaced, or a `when` that turns
false, aborts the load in flight. A load never awaits a **Service** or a **Milestone** itself, and a
view never checks a **Service**'s status before it subscribes.

An entry is `pending`, `ready` with a value, or `failed`. Each of them carries `refreshing`, which
says a newer read is on its way, and `error`, which says the last load failed. A failed read again
keeps the value beside its `error`, so a view can tell it from a fresh one. `refreshing` is for
views: code outside React never infers loading status from it.

#### Example: a Query

The deposit form caps its amount at the connected wallet's L1 balance. Funds can arrive from another
tab or a faucet while the form is open, so the **Query** reads again every 15 seconds while a view
subscribes:

```ts
export function l1Balances(
  query: QueryFactory,
  read: (account: Address, token: Address | undefined) => Promise<L1TokenBalance>,
): L1Balances {
  return query<Key, L1TokenBalance>("l1TokenBalance", {
    load: (account, token) => read(account, token),
    poll: L1_BALANCE_REFRESH_MS,
  })
}
```

The **Page** builds it once. A view subscribes to one key like any other **Store**:

```ts
return useStore(account && !wrongChain ? page.l1Balance(account, token) : UNREAD, answer)
```

Code outside React reads a fresh value with `read()`. Here one **Query**'s load reads two others:

```ts
const tokenImmutablesOf = query<[string], OxideTokenImmutables>("tokenImmutablesOf", {
  load: async (token, signal) => {
    const { portal } = await bridgeOf(token).read(signal)
    return tokenImmutables(portal as Address).read(signal)
  },
  stale: 0,
})
```

A **Query** that must wait for boot declares its **Services** and its **Milestones**. The
sponsored-rail check runs a PXE utility, so it loads only after the balance and the deposit replay.
The route gate subscribes to it at once:

```ts
return session.page.query<[], RegistrationPending | false, typeof needs>("sponsoredRail", {
  needs,
  when: session.milestones.passed(RAIL_AFTER),
  async load(signal, { wallet, account, contractService }) {
    // …
  },
  poll: RAIL_RECHECK_MS,
  final: (waiting) => waiting === false,
})()
```

### Coordinators

A **Coordinator** orders work between callers, such as the prover, the registration state machine,
the wallet prompt or the **Session** lock. It is created once at **Page** open, holds no remote
data, and shows its state as a **Store**.

#### Example: a Coordinator

Page-wide components are reached through the **Session**'s `page`. Here a user's transaction runs on
the one prover every **Session** shares:

```ts
const { operations, page } = session
// …
return page.prover.runUserFlow(async () => {
  // …
})
```

### Sessions

A **Session** represents an active wallet that belongs to either a visitor or a signed-in account.
It holds that wallet's **Stores**, and it receives the **Page**'s **Services** as inputs. A **Page**
has one current **Session**. Signing in makes the account's **Session** current, and switching to
another account reloads the **Page**.

Views get the **Session** through `useSession`. Code outside React never reads "the current
**Session**". This code receives the **Session** it runs in from whoever starts it. A **Task** or a
**Query** declares the **Services** it needs, and other code awaits them with `ready()`.

#### Example: a Session

A view gets the **Session** through `useSession`, and takes what it needs from it:

```tsx
const { sipaDeposits, tasks, wake, page } = useSession()
```

### Background Tasks

Any long-lived process is scheduled as a **Task** and orchestrated via the **Runtime**. A **Task**
can define a cadence, be woken on demand, and declare:

- the **Services** it needs as `needs`: it runs only while all of them are ready
- a **Store** that gates it as `when`: it runs only while the **Store** is true
- for a `"once"` **Task**, the **Stores** it reads as `on`: a change runs it again
- the **Milestones** it waits for as `after`

The **Session** defines **Milestones** to control boot order, and every wait on a **Milestone** is
bounded. `milestones.passed` gives the same wait as a **Store**, for a **Query**'s `when`. A run in
flight aborts when a **Service** it needs goes away or its `when` turns false. Inside a run, it
reads a **Query** with `read()`. A **Task**'s output is persistent records in **Stores**.

The **Runtime** never runs two copies of a **Task** at once. It aborts a run when the run is no
longer needed. A **Task** that sets a backoff retries a failed run on it, and the backoff survives a
reload. A best-effort **Task** leaves it out and runs again on its next change or wake. Components
never run their own timers or loops (`setInterval`, `setTimeout`, `*Mount` components). The current
time comes from the shared **Page** clock.

#### When to use a Task vs. a Query

A remote value that matters only while someone reads it is a **Query**. A **Task** writes to a
**Store** what must exist when nobody is watching: records, progress such as a scan cursor, and the
results of its own actions, such as a send or a broadcast. A **Task** may `read()` a **Query**. A
**Query** writes only its own entries: its `load` never writes another **Store**.

Two signs show the wrong choice:

- a **Task** that only copies a remote value into a memory **Store** for views to read: it rebuilds
  a **Query**'s caching, staleness and polling
- a **Query** whose load writes records, or whose poll is relied on to make something happen: it
  stops when its last reader leaves, and the work stops with it

#### Example: Tasks

A **Task** declares what it needs and when it runs, and the **Runtime** does the rest. This one
settles `sent` **Operations** from the chain every 10 seconds, and only while the wallet **Service**
is ready:

```ts
export function operationsSettle({
  wallet,
  operations,
}: {
  wallet: Service<Pick<ObsidionWallet, "node">>
  operations: Pick<Operations, "resolveSent">
}): Task {
  return task("operationsSettle", {
    needs: { wallet },
    every: RESOLVE_SENT_MS,
    run: async ({ wallet }) =>
      void (await bestEffort("unknown", operations.resolveSent(wallet.node))),
  })
}
```

A **Task** that should run only in some states is gated by `when`. `every` can also be a **Store**
of milliseconds that represents a variable cadence. The SIPA check reads L1 only while the deposit
screen shows or signup holds funds, every 4 seconds while the screen is open and every 12 seconds
otherwise:

```ts
const check: Task = task("sipaCheck", {
  needs: { wallet: deps.wallet, keys: deps.keys },
  when: watched,
  every: l1Interval,
  whenHidden: ACTIVE_MS,
  // …
})
```

A `"once"` **Task** that reacts to records declares **Stores** in `on`. It runs again whenever these
one of them changes, and it receives the value as they were when the run started:

```ts
return task("withdrawReports", {
  needs: {},
  on: { list: withdrawals.list },
  every: "once",
  run: async ({ list: { records, hydrated } }) => {
    if (!hydrated) return
    await Promise.all([reportWithdrawFunnel(records, funnel), reportPaylinkClaims(records, claims)])
  },
})
```

A job that must not compete with boot waits for **Milestones** instead of scheduling itself.
Importing an older version's activity runs once, after the balance, the deposit and move replays,
and the history are all in:

```ts
task("historicActivity", {
  needs: { wallet },
  after: {
    firstBalance: true,
    depositsReplayed: true,
    movesReplayed: true,
    historyAtHead: true,
  },
  every: "once",
  run: async () => void (await imports.activity(storageId)),
})
```

## Operations

Every transaction the user starts has ONE durable **Operation** record, from its first proof to its
fate on chain. Its state goes `local → sent → settled | failed`.

- `local`: the wallet is proving or submitting in this tab. Closing the tab loses it.
- `sent`: the transaction hash is saved. From here the chain decides, and the user can close or
  reload the tab and pick up where they left off.

The hash is saved durably BEFORE the node receives the transaction. After submitting, if the wallet
is unsure what happened, the transaction is treated as pending, not failed, because it may exist. At
boot, saved hashes are checked against the chain before anything is marked failed. A record that
never started proving is dropped instead of failed.

Every send goes through the **Page**'s prover, a **Coordinator**. It runs one proof at a time and
orders them by priority, the user's first and background ones after. A send that arrives while
another runs waits its turn.

The **Operation** owns the lifecycle: the state, the hash, the failure, and the start and end times.
A domain record, such as a payment link, keeps only its own facts plus the `operationId`, and
readers join the two. Everything that asks "is something running?" reads **Operations** only.

A reorg that removes a transaction reopens its **Operation**, which then settles or fails again. The
wallet has a single reorg detector.

A user's transaction never runs as a **Task**. The user's action begins the **Operation** and sends
it through the prover. **Tasks** may start **Operations** too, such as a deposit address's
broadcast, but they wait their turn behind the user's. The code that sends it owns the **Operation**
while it is `local`. Once the hash is saved and that code returns, the **Runtime** finishes it: one
**Task** settles `sent` **Operations** from the chain, and another (once per **Session**) drops or
fails what an earlier tab left `local`.

From a UX perspective every transaction the user sends meets three goals:

1. the wallet shows when the tab can NOT be closed, without blocking the user
2. the wallet shows when the tab can be closed, and the transaction goes on by itself
3. after submit, the user can leave, reload or close the browser and pick up where they left off

A bug against any of them is fixed in the **Operation** layer, never in one screen's **Store**.

## Views

### Component state

Local component state only relevant to that view can reside in said view via a `useState` hook or
similar, for example: form input, focus, whether a sheet is open or measured layout.

A screen whose steps span several async commands, such as signup or sign-in, uses a screen flow
instead. `useScreenFlow` builds it (once per component mount): an in-memory **Store** with the
screen's state, one pure **Transition** over it, and the commands that drive it. The flow starts
when the screen appears and aborts when the screen goes. The screen reads the flow's state with
`useStore` and calls its commands.

A view reads remote values by subscribing to a **Query**, the same way it reads any other **Store**.
Any debounced lookup as the user types, such as a tag check, is a **Query** keyed by what was typed.
The view writes the key, and `lookup` reads the key's entry once it has held for a delay, so the
view runs no timer.

Hooks NEVER return JSX.

#### Example: a screen flow

The sign-in screen's state changes only through its pure **Transition**. Here is what "back" does:

```ts
export function signInTransition(s: SignInState, e: SignInEvent): SignInState {
  switch (e.type) {
    // …
    case "back":
      return {
        ...s,
        confirming: false,
        reserved: undefined,
        confirmError: undefined,
        typed: "",
        found: undefined,
        notice: undefined,
        selectedTag: e.tag,
      }
    // …
  }
}
```

The flow holds that state in one memory **Store**, sends every change through the **Transition**,
and offers a read-only view with its commands:

```ts
const state = memoryStore<SignInState>({
  shown: false,
  prepared: "pending",
  typed: "",
  // …
})
const dispatch = (event: SignInEvent) => state.set(signInTransition(state.get(), event))
// …
return {
  state: state.readonly,
  // …
  back() {
    end("superseded")
    dropResolve()
    closeRow()
    dispatch({ type: "back", tag: route().handle })
    showScreen(true)
  },
}
```

The screen builds the flow once per mount with `useScreenFlow`, reads its state through `useStore`,
and calls its commands:

```tsx
const flow = useScreenFlow(
  { navigate, params, nextRoute, gate: { gate, cancel: cancelGate } },
  (latest) => openSignInFlow({ session: opened, origin: location.origin }, latest),
)
const s = useStore(flow.state)
// …
const { back, cancel: cancelSignIn, continueSignup, showPasskeys } = flow
```

`latest` gives the flow the latest render's inputs, such as `navigate`, so a command never acts on a
stale one.

### Component structure

A React component lives in a folder named after it. The folder holds the component's `.tsx` file,
its `.module.css` file when it has styles of its own, and any util that no other component uses. A
hook that needs the DOM or a browser global also sits there when only this component uses it,
because `wallet-features` can't hold it. Nothing else from the engine or the features sits in the
folder.

A component holds no user-facing text. It imports its words from a `.copy.ts` file and fills their
placeholders with `fmt`. A feature's views take their words from the feature's copy file in
`wallet-features`, because the web wallet and the mobile app share them. A part in `ui/parts/` or a
view in `ui/shell/` keeps its words in a `.copy.ts` file in its own folder, because each front draws
its own. Words or styles that several parts share live in the nearest shared copy file or
stylesheet. There are no barrel `index.ts` files.

#### Example: a view

The line under a deposit address whose broadcast hasn't landed yet. It reads its record from the
**Session** through `useStore`, narrowed by a **Selector**, and its Retry button calls the
**Store**'s action and then wakes the **Task** that broadcasts:

```tsx
export function BroadcastStatusRow({
  address,
  fallback = copy.waiting,
}: {
  address: string
  fallback?: ReactNode
}) {
  const { sipaDeposits, tasks, wake, page } = useSession()
  const job = useStore(sipaDeposits.view, (set) => selectSipaDeposit(set, address)?.broadcast)
  // …
  return (
    <div className="ww-send-to__note" data-testid="broadcast-status" data-status={status}>
      {working && <Spinner size={12} />}
      <span>{line}</span>
      {status === "retrying" && (
        <button
          type="button"
          className="zkm-btn-reset ww-send-to__link"
          data-testid="broadcast-retry"
          onClick={() =>
            void sipaDeposits
              .apply(address, { type: "broadcastRetry" })
              .then(() => wake(tasks.sipaBroadcasts))
          }
        >
          {copy.retry}
        </button>
      )}
    </div>
  )
}
```

Every string comes from the feature's copy file in `wallet-features`:

```ts
export default {
  waiting: "Publishing your address shortly",
  // …
  retrying: "Couldn't publish yet. Trying again soon",
  retry: "Re-broadcast",
} as const
```

The view never writes the record itself. `apply` runs the deposit's **Transition**, and the woken
**Task** does the broadcast.

## Error handling

The wallet only ever throws named errors, using the `WalletError` class with a code from a closed
set. Lower packages, such as the sdk, throw their own typed errors and the wallet converts them into
a code with `toFailure`. Errors never declare their messages in plain English, but use codes that
then can be translated into human-readable copy. If an error is to be persisted in a **Store**'s
record, it holds the error code and NEVER copy. The record may also store additional debug detail
that is never shown to the user.

The wallet only catches errors in four places:

- where it calls I/O, to convert the error into a code
- at the screen level, to show it
- in `bestEffort`, for work whose failure must not fail the caller, which logs it under a code
- in a parser, to say the input isn't valid, as `normalizeTag` does by returning `null`

An error is never swallowed (`.catch(() => {})`), and its message never reaches the UI. A `catch`
around I/O never returns a fallback. When the caller must go on, the work runs through
`bestEffort`, and the caller picks the fallback.

### Example: errors

The **Operations** **Store** refuses to begin an **Operation** that is already running or already
sent. It waits for its records to load, so the check never runs on an empty list. It throws a code,
and the second argument is debug detail that is never shown:

```ts
await loadRecords(store.view)
if (live.get().has(operationId) || beginning.has(operationId))
  throw new WalletError("operation.running", operationId)
const held = store.view.get().records.find((r) => r.operationId === operationId)
if (held?.state === "sent" || held?.state === "settled")
  throw new WalletError("operation.sent", operationId)
```

The words for each code live in `wallet-features`:

```ts
export default {
  // …
  "operation.running": "This transaction is already in progress.",
  "operation.sent": "This transaction was already sent.",
  "unknown": "Something went wrong. Try again.",
} as const satisfies Partial<Record<ErrorCode, string>>
```

A screen turns any error into words with one function, so raw error text never renders:

```ts
export function errorMessage(e: unknown): string {
  return errorCopy(e) ?? copy.unknown
}
```

A record that fails stores the code the same way. An error from a lower package gets a fallback
code, and its message survives only as debug detail:

```ts
failure: toFailure(err, "deposit.broadcastFailed"),
```

## Repository structure

The wallet app is split by role:

- `app/` composes the **Page**: the entry, the routes, the gates, and the parts of each **Session**
  that only the web has
- `session/` builds the **Session** and the state shared across features, such as the account
  identity and the connected L1 wallet
- `platform/` holds the browser adapters only: storage, passkeys, the PXE store, messaging
- `ui/<x>/` holds one feature's views
- `ui/parts/` holds presentational parts that never read the **Session**
- `ui/shell/` holds the page-level views

The engine sits in front-core's `engine/<x>/`. The features sit in `wallet-features`, which the web
wallet and the mobile app share: `src/<x>/` holds one feature each, and `src/session/` composes each
**Session**'s **Tasks** and parts above every feature. Presentation code that several features
share, such as `fmt` and the formatting of amounts, sits at the root of `src/`, below every feature.
`wallet-features` holds `.ts` files only, with no JSX, DOM or browser globals, and only its hook
files, named `use*.ts`, import React.

Features are ranked, and a feature imports only features ranked below it, so there are no cycles.
The web's `session/` imports no feature, and `platform/` imports only `platform/`. A component that
reads the **Session** and that several features use lives in the lowest feature that owns it. A
component that never reads the **Session** goes to `ui/parts/`.

Which package code belongs in, from core up to the wallet, follows
[the package layering](../../CLAUDE.md#package-layering).

## Copy and product

Every string the wallet shows was written or vetted by a human. Copy moves verbatim when code moves,
and it is NEVER reworded as a side effect of a change. A new state that needs new text gets a new
string, which is flagged as proposed in the PR so a human can approve it.

Copy follows [the repo's style rules](../../CLAUDE.md#style): "funds", not "money", US spelling, and
"reverted" for an undone transaction.

Background work shows in the notification area. A change follows the design mockups and adds no new
surface (a banner, a floating bar, a new modal) that the mockups don't have.

## Edge cases and accidental complexity

Before covering edge cases, it is very important to assess whether the mentioned case can ever
happen in the live environment. A case needs no guard, fallback or error type (and existing ones
should be deleted) when it is ruled out by:

- its types
- a **Store** invariant
- every caller
- the platform (the wallet runs in a single tab)
- the pinned upstream code

Cases that do happen must always be handled:

- network failures
- reorgs
- a crash at any `await`
- data from older builds
- anything that could strand funds

We should avoid accidental complexity at all costs, since it often leads to code designed around the
wrong constraints. When a bug class recurs, delete the layer that causes it instead of adding a
primitive to patch it.

Every concern that cuts across features has ONE owner: boot order (the **Milestones**), reorgs (the
one reorg detector), whether the tab can close (the **Operations**), proving order (the prover),
each remote value (its one **Query**), and retrying work (the **Runtime**'s backoff). A fix extends
that owner. It never adds a second path or a check at each call site.

The single tab is a guarantee, not an assumption. The PXE's database takes an exclusive lock, and
the wallet refuses to run in a second tab. Never build cross-tab locks, storage events, leader
election or reload paths. A finding that only matters with two live tabs is not a bug.

## Testing strategy

Testing should be done on actual logic from the engine and the features, avoiding React/view tests
as much as possible. Components should be written in a way that allows this, so most of the repo's
tests can run in plain node environments. The end-to-end journeys are the safety net for screens.
Never change their assertions to make them pass.

Tests of the engine and the features replace real dependencies with in-memory fakes of their public
interfaces. Every fake has a contract test that runs the same cases against the real implementation,
so the fake can't drift from it. A fake never computes a value the code derives, such as a
nullifier, an address or a key, from inputs the test controls. A test like that passes whatever key
production uses. Stub such values at the boundary, and test the real derivation once, against the
real implementation with a real account.

A test asserts what a caller observes, such as a return value or stored state. It has to earn its
place: it covers a line or branch no other test covers, it pins an ordering that coverage can't see
(a race, a reorg, a crash between writes), or it is the only test that asserts idempotency, a
security check, drift from another copy (`vendor/oxide`, `iac` or another package), an invariant, a
migration case or a review fix.

Tests NEVER:

- mock the wallet's own modules, the design system or the router (`vi.mock`)
- read source files
- assert copy text
- use snapshots
- assert that a mock or fake behaves as configured
- only check the arguments a call received

Before relying on a shortcut ("this skips the claim", "this costs nothing"), prove it fires: a log
count, an end-to-end run, or a test that fails when it is removed. A fast path that never fires
hides behind the slow path, so tests pass and the docs read as true. Fix it or delete it, along with
its docs.

## Linter

These rules are enforced to the maximum possible extent via `eslint`, the repo's `debt-check` and
the strict TypeScript config every package extends. A rule without an automated check is debt, and
whoever finds it adds the check. Rules are never weakened to make a check pass.

Disabling a rule is not allowed unless the disabling comment names the debt-removal issue that will
remove it (`-- ZKM-<n>`). A disable covers one line and names the rules it turns off, and a disable
that suppresses nothing fails. The number of disables for each issue can only go down, and the work
that closes an issue deletes all of them.

## Performance

The wallet has to run on constrained mobile devices, so performance has to be taken into serious
consideration. The boot order and **Milestones** are designed to give the user feedback and
reassurance on the status of their funds as soon as possible. The target is an operational app
(balance settled, history loaded), not first paint. Avoid:

- unbounded searches or scans of the chains (both L1 and L2)
- scans or reads whose RPC calls grow with the number of items (both L1 and L2): a pass should have
  a fixed request budget
- unbounded concurrency on heavy tasks
- saturating PXE's serialized job queue

Do:

- batch RPC calls
- read public status directly from the L2 node, not through the PXE
- bound scans with cursors
- load contract artifacts with `await import`
- poll a value only while a view subscribes to it: polls follow the **Page**'s pace, pause while the
  tab is hidden, and stop for good once `final` says the value can no longer change
- read each remote value through its one **Query**, so every caller shares one cached value and one
  load in flight

Measure performance against the production RPC. Public and staging endpoints rate-limit, drop logs
and answer at different speeds, so numbers taken on them describe the endpoint, not the wallet.

## Removing debt

It is important to remove technical debt as we go. We should attempt to do so as we implement new
features, and leave the code we touched in a better state than we found it. New code never adds
debt: the number of tagged disables and known violations in `debt-check`'s layout baseline can only
go down.

All debt, fixed or left behind, should be tied to an issue in the web-wallet refactor project (which
should be checked first in case an issue already exists):
https://linear.app/aztec-labs/project/web-wallet-in-place-refactor-4555c0d56707

A change that leaves debt names it in the PR and issue that removes it. A change opens a new issue
only if it closes at least as many.

A change deletes what it replaces. When new code takes over a job, the old path goes in the same
change, or in the same PR stack: there are no shims, no compatibility layers and no flag that keeps
both alive.

A smaller diff never justifies breaking a rule. When a change has to choose, the cleaner option
wins, even if the diff is bigger.

## When to stop and ask

Stop and ask, instead of guessing, when:

- a change would alter user-visible behavior, the meaning of stored data, analytics event names, or
  an end-to-end assertion, and nobody approved it
- a design choice isn't settled by these rules or by the task
- one of these rules seems to block the change: don't work around it
- the fix needs a new record type, **Store** or abstraction
- the change would need to copy or patch `@oxide/*` or `@aztec/*` logic: fix it upstream instead
- something in the environment fails (a build output, the sandbox, OPFS) and the change didn't cause
  it: report it, don't repair it

Declining a review finding, with a reason, is a valid outcome. A review finding is closed when a
review of the current code drops it, not when someone replies to it. Automated reviewers such as
Greptile keep a finding in their summary until a fix lands or they accept the reasoning, so check
the summary as well as the threads before calling a PR done.
