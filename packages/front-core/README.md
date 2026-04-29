# @obsidion/front-core

## What belongs here

Persistence (storage classes, `IStorageAdapter`), non-contract business
logic, HTTP services (relayer, gateway, sender-discovery,
ENS/CCIP-Read clients), in-memory aggregators, pure data transforms,
domain services that don't call contracts, and the React contexts/hooks
built on top of all of those. Anything you'd want to share with a
hypothetical web build of the wallet belongs here.

Concrete examples already in this package:

- `AddressBookStorage`, `TokenStorage`, `BalanceStorage`,
  `AccountStorage` — JSON-DTO persistence classes.
- `DepositStorage`, `WithdrawalStorage`, `RecordStorage` — bridge state
  with subscription kernel.
- `DepositTrackingService`, `WithdrawalTrackingService` — poll an HTTP
  relayer/gateway, patch storage, fire listeners.
- `BridgeActivityFeed` — in-memory aggregator merging two stores into a
  unified subscribe-able feed.
- `useAccount`, `useTokenAction`, `usePaylink`, `useFaucet` etc. —
  React hooks over front-core storage and services.

What does NOT belong here:

- `contract.methods.X()` calls or on-chain-typed payloads →
  `@obsidion/sdk`.
- Noir source or contract codegen → `@obsidion/contracts`.
- Mobile-only runtime adapters (RN AsyncStorage impl, App Attest,
  CryptoKit, JSI bindings, SwiftUI bridge prop builders) →
  `wallet-mobile/src/`.

This package depends on `@obsidion/sdk` for shared types (account /
wallet / address / network shapes) and for a small number of utility
helpers and service entry points that hooks like `useFaucet`,
`usePaylink`, and the asset/account flows compose against at runtime.
What it does NOT do is originate contract method calls of its own —
no `contract.methods.X()` lives in this package. If a future PR adds
one, that code belongs in `@obsidion/sdk`, not here.

See the root `CLAUDE.md` "Package Layering" section for the full rule
set, decision tree, and gotchas.
