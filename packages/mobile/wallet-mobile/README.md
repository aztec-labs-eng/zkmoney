# @obsidion/wallet-mobile

## What belongs here

React Native / Expo / JSI / SwiftUI bridge prop builders, and the
iOS-only / mobile-flavored glue that composes `@obsidion/front-core`
services into a working app. The three buckets:

- **`src/platform/`** — Mobile-flavored adapters and services that aren't
  part of the React/TS app surface. Most of this is RN/Expo/CryptoKit-
  coupled: `AsyncStorageAdapter` and `MobileContractServiceStorage` (RN
  AsyncStorage / Expo SecureStore), App Attest service + circuit
  (CryptoKit + JSI), passkey + zkJWT prover wrappers,
  `SponsorZkFeeProvider` / `SimulatorFeeProvider` (mobile fee sourcing),
  `TagAttestService`.
  A few entries here are pure-TS or HTTP-only (`DepositAddressService`
  is an ENS-gateway HTTP client, `fees/dateUtils.ts` is a leaf helper)
  and are noted in the root `CLAUDE.md` "Pending follow-ups" as
  candidates to migrate to `@obsidion/front-core` later.
- **`src/`** — React/TS app surface: hooks, contexts, components,
  navigation, deep-link handling, screen state machines. These compose
  `@obsidion/front-core` services with `src/platform/` adapters and
  the `modules/native-ui/` SwiftUI views.
- **`modules/native-ui/`** — SwiftUI screens hosted via Expo Modules.
  Each screen has a Module + ExpoView + ContentView triplet (see root
  `CLAUDE.md` "SwiftUI native UI architecture").

The heuristic for splitting work between this package and
`@obsidion/front-core`: **anything you'd want to share with a future
web build of the wallet belongs in front-core, not here.** If a piece
of code only makes sense on iOS — or only against the bb-rn JSI prover,
the op-sqlite store, AsyncStorage, App Attest, etc. — it belongs in
this package.

What does NOT belong here:

- Storage classes for shared/portable data → `@obsidion/front-core`
  (the storage class itself), with the mobile `IStorageAdapter`
  implementation here under `src/platform/adapters/`.
- HTTP service clients (relayer, gateway) → `@obsidion/front-core`.
- `contract.methods.X()` calls → `@obsidion/sdk`.
- Noir source or contract codegen → `@obsidion/contracts`.

See the root `CLAUDE.md` "Package Layering" section for the full rule
set, decision tree, and gotchas, plus the existing `Mobile Architecture`
notes for WASM elimination, JSI bindings, pnpm.overrides, and Metro
config quirks.
