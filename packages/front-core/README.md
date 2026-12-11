# @obsidion/front-core

## What belongs here

The wallet engine: the `Database` and the **Stores** whose values outlive a screen, the
**Transitions** that change them, the **Services** and **Queries** that reach the outside (relayer,
gateway, ENS/CCIP-Read clients), the **Coordinators**, and the **Runtime** that runs every **Task**.
These are the engine's building blocks. Anything that combines them is a feature, however many
features use it, and belongs in `@obsidion/wallet-features`, which the fronts share. The engine has
no React, DOM, copy or display formatting; outside it, `src/react/` holds the React bindings over
the engine, such as `useStore`. The engine follows the
[wallet architecture and coding guidelines](../../internal-docs/conventions/wallet-architecture.md#the-engine).

Two subpaths hold browser-only code that `./headless` never reaches: `./opfs` opens the wallet database and the PXE store over OPFS, and `./noir` proves a plain Noir circuit.

Concrete examples already in this package:

- `createBalanceStore` — the account's last balance reads on the `Database`.
- `createContacts` — the account's contact book on the `Database`.
- `createSipaDeposits` — the session's SIPA deposit records on the `Database`.
- `openAccount`, `openToken`, `openTeeSigner` — **Services** over the wallet, built with
  `service` (`engine/runtime/service.ts`).
- `queries` — builds each **Query**, a remote value cached by its arguments (`engine/runtime/query.ts`).
- `startRuntime` — runs a **Session**'s **Tasks** (`engine/runtime/runtime.ts`).

What does NOT belong here:

- `contract.methods.X()` calls or on-chain-typed payloads →
  `@obsidion/sdk`.
- Noir source or contract codegen → `@obsidion/contracts`.
- Screen flows, view **Selectors**, hooks, words, **Tasks** and anything else that combines the
  building blocks, however many features use it → `@obsidion/wallet-features`.
- A browser adapter tied to one front, such as the web's bb.js start options → `web-wallet/src/`, and WebAuthn → `@obsidion/passkey-web`.

This package depends on `@obsidion/sdk` for shared types (account /
wallet / address / network shapes) and for a small number of utility
helpers and service entry points that the asset and account flows
compose against at runtime.
What it does NOT do is originate contract method calls of its own —
no `contract.methods.X()` lives in this package. If a future PR adds
one, that code belongs in `@obsidion/sdk`, not here.

See the root `CLAUDE.md` "Package Layering" section for the full rule
set, decision tree, and gotchas.
