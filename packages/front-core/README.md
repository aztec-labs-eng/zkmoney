# @obsidion/front-core

## What belongs here

The wallet engine: the `Database` and the **Stores** whose values outlive a screen, the
**Transitions** that change them, the **Services** and **Queries** that reach the outside (relayer,
gateway, ENS/CCIP-Read clients), the **Coordinators**, and the **Runtime** that runs every **Task**.
Code belongs here when the engine or more than one feature relies on it, whether it is a rule, a
data transform or a **Task**. What only one feature relies on belongs to that feature in
`@obsidion/wallet-features`, which the fronts share. The engine has no React, DOM, copy or display
formatting; outside it, `src/react/` holds the React bindings over the engine, such as `useStore`.
The engine follows the
[wallet architecture and coding guidelines](../../docs/conventions/wallet-architecture.md#the-engine).

Concrete examples already in this package:

- `createBalanceStore` — the account's last balance reads on the `Database`.
- `createContacts` — the account's contact book on the `Database`.
- `createSipaDeposits` — the session's SIPA deposit records on the `Database`.
- `selectFeed` — the activity feed as a pure **Selector** over the stores. It is engine because
  Activity and Contacts both read it.
- `openAccount`, `openToken`, `openTeeSigner` — **Services** over the wallet, built with
  `service` (`engine/runtime/service.ts`).
- `queries` — builds each **Query**, a remote value cached by its arguments (`engine/runtime/query.ts`).
- `startRuntime` — runs a **Session**'s **Tasks** (`engine/runtime/runtime.ts`).

What does NOT belong here:

- `contract.methods.X()` calls or on-chain-typed payloads →
  `@obsidion/sdk`.
- Noir source or contract codegen → `@obsidion/contracts`.
- What only one feature relies on: its screen flows, view **Selectors**, hooks, words and **Tasks**
  → `@obsidion/wallet-features`.
- Browser-only runtime adapters (the OPFS `DatabaseBackend`, the OPFS
  PXE store, WebAuthn glue) → `web-wallet/src/`.

This package depends on `@obsidion/sdk` for shared types (account /
wallet / address / network shapes) and for a small number of utility
helpers and service entry points that the asset and account flows
compose against at runtime.
What it does NOT do is originate contract method calls of its own —
no `contract.methods.X()` lives in this package. If a future PR adds
one, that code belongs in `@obsidion/sdk`, not here.

See the root `CLAUDE.md` "Package Layering" section for the full rule
set, decision tree, and gotchas.
