---
title: Code reuse inventory for the web wallet
---

# Code reuse inventory for the web wallet

**Derisking question:** how much existing TS can the web wallet reuse, and what are the gaps?

**Answer:** most of it. Browser PXE + WASM proving is already proven in-repo by `web-bench`;
`front-core` is browser-safe by design (zero react-native/expo/node imports in `src/`); the sdk's
root export has no node-only imports. A **previous full web wallet existed** —
`packages/wallet-web`, deleted 2026-04-03 in commit `c7380d207` — and its browser adapters
(storage, contract storage, WebAuthn) are recoverable via `git show c7380d207^:packages/wallet-web/…`
and are the fastest path through the platform seams.

## 1. Feasibility proof: `packages/web-bench`

A Vite + React SPA running a full in-browser PXE with multithreaded WASM proving against sandbox.

- PXE bootstrap is two lines: `createAztecNodeClient(NODE_URL)` then
  `ObsidionWallet.create(node, { proverEnabled: true })` (`web-bench/src/bench.ts:40-43`) — the
  lazy PXE client (`@aztec/pxe/client/lazy`) defaults to WASM prover/simulator and an IndexedDB
  store when nothing is injected. Mobile uses the *same* `create` path with native
  prover/store/simulator injected — only the injected runtime differs.
- The Vite config is the WASM recipe (`web-bench/vite.config.ts`): COOP `same-origin` + COEP
  `require-corp` (→ `crossOriginIsolated` → `SharedArrayBuffer` → bb.js threads),
  `optimizeDeps.exclude` for the three WASM packages, node polyfills + hand-written mocks for
  `fs`/`module`/`async_hooks`/etc.
- **Caution:** web-bench's key handling is a bench shortcut — random MSK in plaintext
  localStorage, secret embedded in `user.id`, `rp.id = location.hostname`. Reuse its Vite config
  and signer mechanics, never its key model
  (see [passkeys §5](./03-passkeys-prf.md#5-risks--gaps)).

## 2. Reuse table

| Package / seam | Browser-compatible? | Gap for web-wallet |
| --- | --- | --- |
| `@obsidion/sdk` root export (wallet, token, paylink, tag services) | Yes (no node imports in `src/`; viem is the `@aztec/viem` fork) | Avoid `./test` and `./backend` subpaths (node-only) |
| `@obsidion/front-core` (storages, services, contexts, hooks) | Yes — built for this; `ObsidionCoreProvider`/`ObsidionAppProvider`/`initializePXE` take platform via injection | Supply the injected impls below |
| `IStorageAdapter` (`front-core/src/core/storages/adapter.ts`) | interface | **Built:** `WebStorageAdapter` (`web-wallet/src/platform/storage/`) |
| `CryptoProvider` (`front-core/src/core/storages/CryptoProvider.ts`) | interface | No web impl — at-rest encryption is future work via upstream `@aztec/wallets/embedded/store-encryption`'s `openEncryptedEmbeddedStores` (its `getEncryptionKey` seam takes a PRF-derived 32-byte key) |
| `IContractServiceStorage` | `NodeContractServiceStorage` works but is in-memory | **Built:** `BrowserContractServiceStorage` (persistent, network-scoped) |
| `AlphaAuthService` (`sdk/src/obsidion/alpha/auth/AlphaAuthService.ts`) | interface + browser signer (`WebAuthnAlphaAuthProvider`) exist | **Built:** `WebAlphaAuthService` over the sdk's canonical `mskPrf` ([passkeys §3](./03-passkeys-prf.md#3-browser-replication-checklist)) |
| TEE / SIPA / bridge clients | Yes ([SIPA §5](./02-sipa-oxide.md#5-web-wallet-integration-checklist)) | Wired (`src/features/{deposit,paylink}`; enclave/resolver reached same-origin via the `/svc/*` proxies) |
| `packages/auth-web` | static RP host | `wallet.zk.money` related-origins ask filed (roadmap U9) |
| `packages/paylink-web` | static | Intended home for the browser paylink claim UI ("will land in this package later" per its README) |
| `packages/web-faucet` | Yes, but no Aztec | Reusable patterns only: Google OAuth cookie session, Vercel functions + `devApi()` dev-server plugin |
| `account-service` backend | HTTP, callable from browser | X-session gate replaces App Attest — built ([X-signup §3](./01-x-signup.md#3-the-decided-web-flow)); reached same-origin via the `/svc/account` proxy (port 5060 is browser-restricted) |

One nuance in front-core: `InitializePXEOptions.proverEnabled` is overridable — the default is
`opts.proverEnabled ?? (isProd || !!customProver)` (`front-core/src/contexts/useAztecContext.tsx`);
the web wallet passes `true` on sandbox for real browser proving.

## 3. The deleted `wallet-web` (adapters ported — kept for reference)

> Status: `WebStorageAdapter` and `BrowserContractServiceStorage` are ported and tested in
> `packages/web-wallet/src/platform/`; `WebAuthnAPIBrowser` was superseded by the
> `PasskeyCeremony` seam (PRF-based, unlike the old scheme). Recovery instructions below remain
> for the UI surfaces if ever wanted.

`git show c7380d207^:packages/wallet-web/src/backend/adapter.ts` etc. Highest-value files:

- `backend/adapter.ts` — `WebStorageAdapter implements IStorageAdapter` (localStorage).
- `backend/BrowserContractServiceStorage.ts` — persistent `IContractServiceStorage` keyed by
  network, with `switchNetwork`.
- `backend/WebAuthnAPIBrowser.ts` (206 lines) — browser counterpart to `PasskeyAPIMobile`.
- `src/App.tsx` — the provider composition example (`ObsidionCoreProvider` → `initializePXE` →
  `ObsidionAppProvider` with a `useAuthenticator`).

It predates ~3 months of front-core evolution (`ObsidionCoreProvider` now requires
`networkConfig`; the email-binding feature was removed) — port the adapters, rewrite the app
shell.

## 4. Patterns to lift from the reference repos

Neither aztec-kit nor demo-wallet uses WebAuthn/passkeys — the passkey layer is
obsidion-specific. Both are Aztec-v5 browser-PXE references.

- **demo-wallet** (its `wallet-service.ts`): rollup-scoped **OPFS sqlite** stores
  (`AztecSQLiteOPFSStore`, separate PXE and wallet DBs, SAH-pool dirs) — the persistence model the
  web wallet adopts (`src/platform/storage/createPxeStore.ts`). Its `vite.config.ts` uses COEP
  with CORP `cross-origin` (embeddable as an iframe) and a `sqliteRuntimeAssetsPlugin` fixing a
  prod 404 on `sqlite3.wasm`.
- **aztec-kit** (its `@aztec-kit/common` vite helpers): a packaged Vite plugin set —
  `aztecVitePlugin` (headers + `optimizeDeps.exclude`), `wasmContentTypePlugin`,
  `sqliteRuntimeAssetsPlugin`, `nodePolyfillsFix`, `chunkSizeValidator`. Also its
  `embedded-wallet.ts` — pluggable `StoreBackend` (`sqlite-opfs` | `indexeddb`), optional at-rest
  encryption (sqlite3mc ChaCha20), ephemeral mode. Note the OPFS-origin-includes-port gotcha
  (`server.strictPort`).

## 5. Net-new work — status

| Item | Status |
| --- | --- |
| Vite config (COOP/COEP, polyfills, WASM) | **Done** — Vite 8 minimal, measured polyfills + one KZG stub (`vite.config.ts` is authoritative; the web-bench mock pile proved unnecessary on Vite 8) |
| `IStorageAdapter` / `IContractServiceStorage` browser impls | **Done** (localStorage; network-scoped contract storage); the PXE store is OPFS sqlite, rollup-scoped (`src/platform/storage/createPxeStore.ts`, demo-wallet pattern) |
| Browser `AlphaAuthService` (PRF→MSK, identity map, pubkey recovery) | **Done** (`src/platform/auth/`); related-origins ask filed (roadmap U9) |
| `proverEnabled` parameterization in front-core's `initializePXE` | **Done** — `opts.proverEnabled ?? (isProd || !!customProver)` (`useAztecContext.tsx`) |
| Campaign UI (X claim, balances, paylinks) | **Done** — `src/features/{onboarding,paylink,deposit}`, Home balance via front-core `useBalance()` |
| Contract workstreams | **Done** — Noir ([04](./04-account-authwit.md)), `ClaimFPC` ([10](./10-fpc-eligibility.md)), SDK helpers in `packages/sdk/src/feePaymentMethod/` |
