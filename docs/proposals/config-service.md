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
  runtime, persisted across launches, and observable so any screen updates the instant a value
  changes. First setting: **Dev Mode**, toggleable via a checkbox in settings. Dev Mode has no
  behavioral effect yet; it exists so future features can gate on it.
- **v2 (sketched in [§8](#8-remote-config-v2--sketch-not-in-scope))**: a remote config layer — a
  fetched document supplies values that today are baked in as build-time env vars (oxide manifest
  URL, registry URLs, contract addresses, service endpoints).
- Persistence is injected via the existing `IStorageAdapter` interface: **SQLite (op-sqlite)** on
  mobile, **localStorage** on web. The service never knows which backend it's on.

## 2. Placement (package layering)

Following the decision tree in [CLAUDE.md (Package Layering)](../../CLAUDE.md#package-layering):

| Piece | Package | Rule applied |
| --- | --- | --- |
| `LocalConfig` type, defaults, storage key prefix | `@obsidion/core` (`./types`, `./constants`) | Pure types/constants with no runtime logic → core. Also future-proofing: remote config will carry values (contract addresses, endpoints) that sdk-layer code may need to read, and sdk cannot import front-core. |
| `ConfigService` (observable store), `ConfigProvider`, `useConfig` / `useConfigValue` / `useDevMode` | `@obsidion/front-core` | Persists state via `IStorageAdapter`, no contract calls → front-core. Hooks colocated with their source of truth (gotcha #4). |
| `SqliteStorageAdapter` | `wallet-mobile/src/platform/adapters/` | Mobile-only by import (op-sqlite) — same split as `AsyncStorageAdapter`. |
| localStorage adapter | `web-wallet/src/platform/storage/` | Already exists (`WebStorageAdapter`); gains the optional `watch` capability ([§5](#5-storage-backends-dependency-injection)). |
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
- Boot hydration reads the known key list — the schema is closed and enumerable from
  `LOCAL_CONFIG_DEFAULTS` — so `IStorageAdapter` needs no prefix-scan addition.

Trade-off, accepted: no cross-key atomicity (a multi-setting update is not transactional).
Settings are independent by design; if a future feature genuinely needs an atomically-updated
group, that group becomes one key whose value is an object — per-key granularity and
object-valued entries compose.

## 4. `ConfigService` API (front-core)

New folder `packages/front-core/src/core/config/`, exported through the existing `src/core`
barrel. The service is an **observable store**: a hydrated in-memory snapshot plus a listener
set, with the snapshot replaced immutably on every change so identity change is the signal.

```ts
export class ConfigService {
  constructor(storage: IStorageAdapter)

  /**
   * Hydrate the snapshot from storage and wire external-change invalidation (§5).
   * Boot awaits this before first render, so the UI never sees a defaults flash.
   */
  async init(): Promise<void>

  /** Synchronous, immutable; reference changes exactly when a value changes. */
  getSnapshot(): LocalConfig
  /**
   * Returns unsubscribe. Fires on local set/reset and on external-change invalidation.
   * Shaped (with getSnapshot) for React's useSyncExternalStore, but framework-neutral.
   */
  subscribe(listener: () => void): () => void

  /** Sync read off the snapshot. Before init() resolves, returns the default. */
  get<K extends keyof LocalConfig>(key: K): LocalConfig[K]
  async set<K extends keyof LocalConfig>(key: K, value: LocalConfig[K]): Promise<void>
  /**
   * Remove the override(s); values fall back to defaults. Enumerates known keys and
   * removeItem()s each — never adapter.clear() (§5).
   */
  async reset(key?: keyof LocalConfig): Promise<void>
}
```

Design notes:

- **Constructor injection, not a first-call-injection singleton.** The `.get(adapter)` pattern
  the existing front-core storages use is a service locator: it throws if anything reads config
  before boot wiring runs, forces static-state resets in tests, and
  `ConfigService.get().get("devMode")` reads badly. The composition root (app boot) constructs
  the one instance and owns its singleton-ness ([§6](#6-wiring)). Deviating from the storage-class
  precedent is deliberate and recorded in [§10](#10-alternatives-considered).
- **Write path**: `set` writes the single entry for that key, replaces the snapshot immutably,
  then notifies listeners. `getSnapshot`/`subscribe` are arrow properties, so their identities
  are stable and can be passed to `useSyncExternalStore` unbound.
- **No per-setting sugar methods** (`isDevMode()`/`setDevMode()` pairs don't scale — every new
  setting would grow the class by two methods). The typed `get`/`set` surface plus the
  `useDevMode()` hook are the ergonomic API.
- **No React inside the service.** `subscribe(listener) => unsubscribe` + sync `getSnapshot()`
  is the minimal framework-neutral observable contract (it is, near-verbatim, Svelte's store
  contract; React's `useSyncExternalStore` was designed to consume stores of exactly this
  shape). A non-React consumer needs no binding at all:

```ts
// Plain TS, no framework — e.g. a logger that re-tunes when dev mode flips
const stop = configService.subscribe(() => {
  logger.setVerbose(configService.getSnapshot().devMode)
})
```

### React binding

The hooks are the React-specific layer, beside the existing front-core hooks. React enters the
design here and only here — a future non-React surface imports the service and adds its own
small binding instead.

```ts
// packages/front-core/src/contexts/useConfigContext.tsx
export const ConfigProvider: FC<{ service: ConfigService; children: ReactNode }>
export function useConfigService(): ConfigService

// packages/front-core/src/hooks/useConfig.ts
export function useConfig(): LocalConfig
export function useConfig<K extends keyof LocalConfig>(keys: readonly K[]): Pick<LocalConfig, K>
export function useConfigValue<K extends keyof LocalConfig>(
  key: K,
): { value: LocalConfig[K]; setValue: (v: LocalConfig[K]) => Promise<void> }

export const useDevMode = () => useConfigValue("devMode")
```

- Built on **`useSyncExternalStore`** (React core since 18; the repo pins React 19.1.0 — zero
  new dependencies). It's the only tearing-free way to subscribe React to an external store:
  a hand-rolled `useEffect`+`useState` subscription can render two components with different
  config values in the same pass under concurrent rendering. It's React core, not DOM, so it
  works identically on React Native — which is what lets the hooks live in front-core.
- `useConfigValue(key)` selects a primitive, and `useSyncExternalStore` compares snapshots with
  `Object.is` — the component re-renders **only when that key's value changes**. Keys are typed
  (`K extends keyof LocalConfig`), so a typo is a compile error and the return type narrows.
- `useConfig(keys)` needs a **cached selector**: its snapshot function must be referentially
  stable (a fresh `Pick` object per call reads as "changed" and loops). A ~12-line cache returns
  the previous picked object unless one of the selected values fails `Object.is`. (React
  publishes this as the `use-sync-external-store/with-selector` shim; on React 19 the base hook
  is core and the cache is small enough to own.)
- `value` is never `undefined`: the snapshot starts at `LOCAL_CONFIG_DEFAULTS` and boot awaits
  `init()` before first render, so the settings checkbox never flickers through an indeterminate
  state.

## 5. Storage backends (dependency injection)

The adapter interface gains one **optional** capability; the existing four methods are
unchanged:

```ts
export interface IStorageAdapter {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  removeItem(key: string): Promise<void>
  clear(): Promise<void>
  /** Optional: notify when ANOTHER context writes a key with this prefix. Returns unwatch. */
  watch?(prefix: string, onChange: (key: string) => void): () => void
}
```

`ConfigService.init()` calls `storage.watch?.(CONFIG_STORAGE_KEY_PREFIX, ...)`; on a
notification it re-reads that key, patches the snapshot, and notifies subscribers. The `?.` call
site means adapters that can't have external writers simply omit the method.

One rule the service must obey on any backend: **never call `adapter.clear()`**.
`WebStorageAdapter.clear()` is `localStorage.clear()` — it wipes the whole origin's storage,
shared with everything else in the app. `reset()` enumerates the known keys and `removeItem()`s
each.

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
- **No `watch`**: the app is a single JS runtime with no external writer, so there is nothing to
  watch. Omitting the method is the correct implementation, not a stub.

### Web — localStorage

Reuse the existing `WebStorageAdapter`, extended with `watch` via the browser's `storage` event —
which has exactly the right semantics: it fires **only in tabs that didn't do the write**,
perfectly complementing the service's own local notify (no echo, no dedup logic). Net effect: a
mounted checkbox in tab A flips live when tab B toggles dev mode.

When the web wallet's planned OPFS-sqlite persistence lands (see
[web-wallet code-reuse §4](../../packages/web-wallet/docs/06-code-reuse.md#4-patterns-to-lift-from-the-reference-repos)),
a sqlite-backed adapter can be swapped in without touching `ConfigService` — that swap is exactly
what the DI seam is for.

### Tests

`ConfigService` unit tests run against the existing `InMemoryStorageAdapter` test helper in
`packages/front-core/test/__test-helpers__/`, plus a watch-capable fake to cover external-change
invalidation. Tests live in front-core (tests live with the code under test).

## 6. Wiring

The composition root constructs and hydrates the one instance, then provides it: to React via
`ConfigProvider`, and to non-React code via a module-scoped accessor set at boot. Singleton-ness
lives in the wiring, not the class.

Config is wired **deliberately outside `useStorage`/`StorageProvider`**: it must be readable
before network/PXE boot, because the remote layer
([§8](#8-remote-config-v2--sketch-not-in-scope)) will later feed endpoints into that very boot
path.

### Mobile

```ts
// App boot
const configService = new ConfigService(new SqliteStorageAdapter())
await configService.init()
// <ConfigProvider service={configService}> above the app tree
```

The other storages keep their `AsyncStorageAdapter` — DI is per-service, and this design opts
config into SQLite as requested.

### Web

Same shape, in the app shell before `PxeBoot`:

```ts
const configService = new ConfigService(new WebStorageAdapter())
await configService.init()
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
plain `<input type="checkbox">` bound to `useDevMode()` — and it updates live if another tab
changes the value ([§5](#5-storage-backends-dependency-injection)). Until then the hooks and
service methods are the API.

### Behavior

v1: toggling Dev Mode persists the flag and nothing else. Future consumers read
`config.get("devMode")` (services) or `useDevMode()` (UI) — no further plumbing needed when the
first gated feature arrives.

## 8. Remote config (v2 — sketch, not in scope)

Three persisted stores, not two — "local" means two different things and they must not share a
schema:

1. **User preferences** (`obsidion_config:*`, the v1 store): local-only keys like `devMode` that
   never have a remote layer. Resolution: explicit value > default.
2. **Remote cache** (`obsidion_config_remote:*`): the fetched document's values, cached per key
   plus one metadata entry (`fetchedAt`/etag).
3. **Local overrides of remote keys** (`obsidion_config_override:*`): dev tooling — pin e.g. an
   oxide endpoint over whatever remote says. Resolution for remote-able keys:
   override > remote cache > baked default.

Correspondingly two schemas: `LocalConfig` (preferences, v1) and `RemoteConfig` (remote-able
keys, whitelisted by type). The service exposes one resolved read surface over both; Dev Mode
stays a preference and never consults remote.

- `RemoteConfigSource` fetches a JSON document from a configured endpoint, validates it against
  a schema, and caches it per key via the same injected adapter. Boot reads the cache, refreshes
  in the background; fetch failure falls back to cache, then defaults — the app never blocks on
  remote config.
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

1. `core`: `LocalConfig`, `LOCAL_CONFIG_DEFAULTS`, `CONFIG_STORAGE_KEY_PREFIX`.
2. `front-core`: optional `watch?` on `IStorageAdapter`; `ConfigService` (observable store +
   `init` hydration); `ConfigProvider`/`useConfigService`; `useConfig`/`useConfigValue`/
   `useDevMode`; Vitest tests against `InMemoryStorageAdapter` + a watch-capable fake.
3. `wallet-mobile`: `SqliteStorageAdapter`, boot wiring, Profile-tab toggle (5-file pattern),
   PreviewApp `ruby generate.rb` if new Swift files are added.
4. `web-wallet`: `watch` on `WebStorageAdapter` (storage event), boot wiring (checkbox deferred
   until a settings surface exists).
5. DESIGN.md §3.1/§3.3/§3.4 updated in the implementation PR (this proposal is docs-only; the
   implementation is what triggers the lockstep rule).

## 10. Alternatives considered

- **Whole config as a single JSON blob under one key** (the shape every existing front-core
  storage uses): rejected — read-merge-write on one entry lets concurrent writers clobber each
  other's unrelated keys, one malformed write costs the whole config, and forward compatibility
  needs unknown-key preservation bookkeeping on every write
  ([§3](#3-data-model)). The blob shape remains right for storages holding one logical value (a
  contact list, a network map); config is N independent values.
- **First-call-injection singleton** (`ConfigService.get(adapter)`, the pattern of every existing
  front-core storage class): rejected — a service locator with hidden temporal coupling (throws
  before boot wiring runs), static-state resets in tests, and a double-`get` call shape.
  Constructor injection keeps the same one-instance runtime, owned by the composition root
  ([§6](#6-wiring)).
- **Schema colocated in front-core** (as `NetworkConfig`/`NetworkStorageConfig` are): rejected.
  The decision tree sends pure types/constants to core, and remote config's future values
  (contract addresses) will be wanted by sdk-layer code that cannot import front-core.
- **Reuse `AsyncStorageAdapter` on mobile**: rejected by requirement (SQLite specified) — and the
  new adapter doubles as the migration path for consolidating mobile persistence on sqlite.
- **Hang Dev Mode off `NetworkStorage`**: wrong ownership — network selection is not an app
  preference, and NetworkStorage is already the most overloaded storage class.
- **A state/observable library**: the bar for a dependency is implementing something genuinely
  hard to get right, and the hard part here — tearing-free React subscription — is already
  inside React (`useSyncExternalStore`). **zustand**: its observable core duplicates ~20 lines
  over that same primitive, and its `persist` middleware writes the whole state as a single blob
  under one key — the shape rejected above; per-key persistence and cross-tab watch would still
  be hand-written. **jotai** (`atomWithStorage`): the closest off-the-shelf match (per-key
  persistence, pluggable storage with cross-tab subscribe), but it inverts ownership — the
  config API becomes atoms, non-React consumers go through jotai's store API, and the
  `IStorageAdapter` bridge is still hand-written. **RxJS / MobX**: wrong weight class for a
  handful of settings.
- **Per-setting sugar methods on the service** (`isDevMode()`/`setDevMode()`): rejected — a
  method pair per setting doesn't scale; the typed `get`/`set` surface plus `useDevMode()` cover
  the ergonomics.
