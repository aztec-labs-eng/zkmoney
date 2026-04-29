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

This package depends on `@obsidion/sdk` for its on-chain type imports
(account/wallet types, network constants), but consumes them as types,
not as call sites — front-core never originates a contract method call.

See the root `CLAUDE.md` "Package Layering" section for the full rule
set, decision tree, and gotchas.
