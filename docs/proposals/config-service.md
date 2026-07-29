---
title: Config service (local-first, remote-ready)
---

# Config Service

Status: proposal. Review branch: `me/config-service-v2`. Nothing in this document is implemented
yet.

## 1. Goal

A single `ConfigService`, shared by `wallet-mobile` and `web-wallet`, that owns runtime app
configuration.

- **v1 (this proposal)**: local config only — a small set of typed settings, changeable at
  runtime, persisted across launches. First setting: **Dev Mode**, toggleable via a checkbox in
  settings. Dev Mode has no behavioral effect yet; it exists so future features can gate on it.
- **v2 (sketched in [§8](#8-remote-config-v2--sketch-not-in-scope))**: a remote config layer — a
  fetched document supplies values that today are baked in as build-time env vars (oxide manifest
  URL, registry URLs, contract addresses, service endpoints).
- Persistence is injected via the existing `IStorageAdapter` interface: **SQLite (op-sqlite)** on
  mobile, **localStorage** on web. The service never knows which backend it's on.

## 2. Placement (package layering)

Following the decision tree in [CLAUDE.md (Package Layering)](../../CLAUDE.md#package-layering):

| Piece | Package | Rule applied |
| --- | --- | --- |
| `LocalConfig` type, defaults, storage key | `@obsidion/core` (`./types`, `./constants`) | Pure types/constants with no runtime logic → core. Also future-proofing: remote config will carry values (contract addresses, endpoints) that sdk-layer code may need to read, and sdk cannot import front-core. |
| `ConfigService`, `useConfigValue` / `useDevMode` hooks | `@obsidion/front-core` | Persists state via `IStorageAdapter`, no contract calls → front-core. Hook colocated with its source of truth (gotcha #4). |
| `SqliteStorageAdapter` | `wallet-mobile/src/platform/adapters/` | Mobile-only by import (op-sqlite) — same split as `AsyncStorageAdapter`. |
| localStorage adapter | `web-wallet/src/platform/storage/` | Already exists (`WebStorageAdapter`); reused as-is. |
| Dev Mode toggle UI | `wallet-mobile` native-ui / `web-wallet` | Platform UI stays in the platform packages. |

An alternative — colocating the schema in front-core next to the service, as `NetworkConfig`
does — was rejected; see [§10](#10-alternatives-considered).

## 3. Data model

In `@obsidion/core`:

```ts
// @obsidion/core/types
export interface LocalConfig {
  devMode: boolean
}

// @obsidion/core/constants
export const LOCAL_CONFIG_DEFAULTS: LocalConfig = { devMode: false }
/** Every setting persists under its own storage key: `obsidion_config:<key>`. */
export const CONFIG_STORAGE_KEY_PREFIX = "obsidion_config:"
```

Persistence rules — **one entry per setting**, not one JSON blob for the whole config:

- Each setting is stored under `CONFIG_STORAGE_KEY_PREFIX + key` (e.g.
  `obsidion_config:devMode`), with the value JSON-encoded so booleans and future object-shaped
  settings round-trip. On the mobile sqlite backend this is literally one row per setting; on
  web, one localStorage entry per setting.
- Storage stays **sparse**: only explicitly-set keys have an entry. A missing entry resolves to
  `LOCAL_CONFIG_DEFAULTS`, so a key the user never touched tracks future default changes, and
  per-key resolution is what makes the remote layer
  ([§8](#8-remote-config-v2--sketch-not-in-scope)) a natural middle layer rather than a
  migration.
- Writes can't collide across settings. A single-blob design does read-merge-write on one entry,
  so two concurrent writers (two web-wallet tabs sharing localStorage; a UI toggle racing a
  background service) can clobber each other's *unrelated* keys. Per-setting entries scope
  last-write-wins to the one key being written — the intended semantics.
- A malformed value is discarded and falls back to the default **for that key only** (parse
  failure costs one setting, not the whole config).
- Forward compatibility is free: entries written by a newer build sit under their own keys, and
  an older build never reads or rewrites them.
- Cold boot primes the in-memory snapshot by reading the known key list — the schema is closed
  and enumerable from `LOCAL_CONFIG_DEFAULTS` — so `IStorageAdapter` needs no prefix-scan
  addition.

Trade-off, accepted: no cross-key atomicity (a multi-setting update is not transactional).
Settings are independent by design; if a future feature genuinely needs an atomically-updated
group, that group becomes one key whose value is an object — per-key granularity and
object-valued entries compose.

## 4. `ConfigService` API (front-core)

New folder `packages/front-core/src/core/config/`, exported through the existing `src/core`
barrel.

```ts
export class ConfigService {
  /** Singleton; first call must inject the adapter (NetworkStorage precedent). */
  static get(storage?: IStorageAdapter): ConfigService

  async get<K extends keyof LocalConfig>(key: K): Promise<LocalConfig[K]>
  async set<K extends keyof LocalConfig>(key: K, value: LocalConfig[K]): Promise<void>
  /** Drop the override(s); resolved value falls back to defaults. */
  async reset(key?: keyof LocalConfig): Promise<void>
  async getAll(): Promise<LocalConfig>

  /** Fires with the resolved config after every set/reset. Returns unsubscribe. */
  subscribe(listener: (config: LocalConfig) => void): () => void

  // Sugar for the first setting — the "easily accessible methods" surface.
  async isDevMode(): Promise<boolean>
  async setDevMode(enabled: boolean): Promise<void>
}
```

Design notes:

- **Async-first** because `IStorageAdapter` is async. The service keeps an in-memory snapshot
  after the first read, so repeat `get`s don't hit disk; `set` writes through the single entry
  for that key and then notifies listeners. `reset(key)` removes that key's entry; `reset()`
  removes every known key's entry.
- **Singleton `.get(adapter)`** matches every existing front-core storage class, so wiring code
  reads the same as `AccountStorage.get(adapter)` et al.
- **No React inside the service.** The React surface is a thin hook beside the existing
  front-core hooks:

```ts
// packages/front-core/src/hooks/useConfig.ts
export function useConfigValue<K extends keyof LocalConfig>(
  key: K,
): { value: LocalConfig[K] | undefined; setValue: (v: LocalConfig[K]) => Promise<void> }

export const useDevMode = () => useConfigValue("devMode")
```

The hook subscribes on mount, so every mounted consumer (e.g. the settings checkbox) re-renders
when any caller changes the value.

## 5. Storage backends (dependency injection)

### Mobile — SQLite

New `SqliteStorageAdapter implements IStorageAdapter` at
`wallet-mobile/src/platform/adapters/SqliteStorageAdapter.ts`, backed by
`@op-engineering/op-sqlite` (already linked into the app via `@obsidion/aztec-sqlite-store`).

- Own DB file (`obsidion_config.sqlite`) with a single table
  `kv(key TEXT PRIMARY KEY, value TEXT)` — one row per setting, so the per-entry model
  ([§3](#3-data-model)) maps 1:1 onto the engine's natural shape. Kept separate from the PXE's
  `aztec_kv.sqlite` so PXE wipes/re-syncs never clear user settings, and the adapter has no
  coupling to the PXE store lifecycle.
- It is a **generic KV adapter, not config-specific** — other front-core storages currently on
  `AsyncStorageAdapter` can migrate to it later without new plumbing.
- Plain op-sqlite, not `AztecAsyncKVStore`: that interface exists to satisfy aztec store
  semantics and is overkill for a 4-method KV.

### Web — localStorage

Reuse the existing `WebStorageAdapter`. When the web wallet's planned OPFS-sqlite persistence
lands (see
[web-wallet code-reuse §4](../../packages/web-wallet/docs/06-code-reuse.md#4-patterns-to-lift-from-the-reference-repos)),
a sqlite-backed adapter can be swapped in without touching `ConfigService` — that swap is exactly
what the DI seam is for.

### Tests

`ConfigService` unit tests run against the existing `InMemoryStorageAdapter` test helper in
`packages/front-core/test/__test-helpers__/`. Tests live in front-core (tests live with the code
under test).

## 6. Wiring

### Mobile

Construct the adapter and prime the singleton early in app boot (`App.tsx`), **deliberately
outside `useStorage`/`StorageProvider`**: config must be readable before network/PXE boot,
because the remote layer ([§8](#8-remote-config-v2--sketch-not-in-scope)) will later feed
endpoints into that very boot path.

```ts
const configService = ConfigService.get(new SqliteStorageAdapter())
```

The other storages keep their `AsyncStorageAdapter` — DI is per-service, and this design opts
config into SQLite as requested.

### Web

Same shape, in the app shell before `PxeBoot`:

```ts
const configService = ConfigService.get(new WebStorageAdapter())
```

## 7. Settings UI — the Dev Mode checkbox

### Mobile (SwiftUI 5-file pattern)

The Profile tab already has the exact precedent: `notificationsEnabled: boolean` +
`onNotificationsToggle` on `NativeProfileTabViewProps`. Dev Mode follows it verbatim:

1. `NativeProfileTabViewProps` gains `devModeEnabled: boolean` and
   `onDevModeToggle?: (event: { nativeEvent: { enabled: boolean } }) => void`.
2. Module + ExpoView pass the prop and wire the `EventDispatcher`.
3. `ProfileTabViewModel` gains `@Published var devModeEnabled: Bool` (VM stays colocated with the
   ContentView — PreviewApp rule).
4. ContentView adds a `Toggle` row in the preferences section; `#Preview` updated.
5. React side binds it: `const { value, setValue } = useDevMode()`.

If a dedicated "Developer" settings section emerges later, the row moves there; the service API
doesn't change.

### Web

`web-wallet` has no settings surface yet (Home/Activity only). When one lands, the checkbox is a
plain `<input type="checkbox">` bound to `useDevMode()`. Until then the hook and service methods
are the API.

### Behavior

v1: toggling Dev Mode persists the flag and nothing else. Future consumers read `isDevMode()`
(services) or `useDevMode()` (UI) — no further plumbing needed when the first gated feature
arrives.

## 8. Remote config (v2 — sketch, not in scope)

A second config layer between baked defaults and local overrides. Resolution order per key:
**local override > remote > baked default**.

- `RemoteConfigSource` fetches a JSON document from a configured endpoint, validates it against a
  schema, and caches it per key under its own prefix (`obsidion_config_remote:<key>`, plus one
  metadata entry for `fetchedAt`/etag) via the same injected adapter. Boot reads the cache,
  refreshes in the background; fetch failure falls back to cache, then defaults — the app never
  blocks on remote config.
- Remote-controllable keys are **whitelisted by type**: a `RemoteConfig` type distinct from
  `LocalConfig`, with the service exposing one resolved view. Dev Mode stays local-only.
- Env vars this would subsume (today `EXPO_PUBLIC_*` in `wallet-mobile/src/config.ts` and
  `VITE_*` in `web-wallet/src/config/env.ts`): oxide manifest URL/version, address-registry URLs,
  account-service URL, enclave URL, contract addresses.
- **Relation to the oxide env registry**: `OXIDE_ENV_PROFILES` + the manifest is already a
  remote-config-shaped mechanism. v2 should generalize the read surface (ConfigService as the one
  place consumers look) rather than duplicate the manifest fetch — whether the manifest folds
  into remote config or stays a distinct source behind it is a v2 decision.
- **Trust**: remote config becomes an input that can redirect endpoints and contract addresses.
  v2 must settle integrity/pinning (e.g. an `expectedGitSha`-style pin like the oxide profile
  carries today, or a signed document) before anything security-relevant moves in. Out of scope
  here.

## 9. Implementation checklist (v1)

1. `core`: `LocalConfig`, `LOCAL_CONFIG_DEFAULTS`, `CONFIG_STORAGE_KEY`.
2. `front-core`: `ConfigService` (+ subscribe), `useConfigValue`/`useDevMode`, Vitest tests
   against `InMemoryStorageAdapter`.
3. `wallet-mobile`: `SqliteStorageAdapter`, boot wiring, Profile-tab toggle (5-file pattern),
   PreviewApp `ruby generate.rb` if new Swift files are added.
4. `web-wallet`: boot wiring (checkbox deferred until a settings surface exists).
5. DESIGN.md §3.1/§3.3/§3.4 updated in the implementation PR (this proposal is docs-only; the
   implementation is what triggers the lockstep rule).

## 10. Alternatives considered

- **Whole config as a single JSON blob under one key** (the shape every existing front-core
  storage uses): rejected — read-merge-write on one entry lets concurrent writers clobber each
  other's unrelated keys, one malformed write costs the whole config, and forward compatibility
  needs unknown-key preservation bookkeeping on every write
  ([§3](#3-data-model)). The blob shape remains right for storages holding one logical value (a
  contact list, a network map); config is N independent values.
- **Schema colocated in front-core** (as `NetworkConfig`/`NetworkStorageConfig` are): rejected.
  The decision tree sends pure types/constants to core, and remote config's future values
  (contract addresses) will be wanted by sdk-layer code that cannot import front-core.
- **Reuse `AsyncStorageAdapter` on mobile**: rejected by requirement (SQLite specified) — and the
  new adapter doubles as the migration path for consolidating mobile persistence on sqlite.
- **Hang Dev Mode off `NetworkStorage`**: wrong ownership — network selection is not an app
  preference, and NetworkStorage is already the most overloaded storage class.
- **A state library (zustand etc.)**: front-core has no state-lib dependency today; `subscribe` +
  a hook covers the need without adding one.
