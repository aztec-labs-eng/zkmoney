# @obsidion/wallet-mobile

## What belongs here

React Native / Expo / JSI / SwiftUI bridge prop builders, and any other
iOS-only / native-only glue. The two distinct buckets:

- **`src/platform/`** — Mobile runtime adapters: `AsyncStorageAdapter` and
  `MobileContractServiceStorage` (RN AsyncStorage), App Attest service
  + circuit (CryptoKit + JSI), passkey + zkJWT prover wrappers,
  `QuoteFeeProvider` / `SponsorZkFeeProvider` (mobile fee sourcing),
  `DepositAddressService` (CREATE2 stealth-address derivation against
  the local L1 client), `TagAttestService`. Anything whose import graph
  touches `react-native`, `expo*`, `@obsidion/aztec-react-native-*`, or
  CryptoKit lives here.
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
