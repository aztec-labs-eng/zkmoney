---
title: Mobile Protocol Generations
---
# Mobile Protocol Generations

The mobile app can boot a frozen Aztec v4 stack or the current v5 stack in one React Native bundle. The two generations must stay separate. Do not mix their Aztec types, RPC methods, contract artifacts, proving keys, or Noir serialization formats.

## Native JSI Rust Trees

Each WASM replacement package has two Rust crates. The tree without a suffix is frozen at v4.3.0. Current v5 work uses the `-v5` tree. The current native crates are v5.0.1, even if the rest of the repository uses a later Aztec package release.

| JSI package | Frozen v4 tree | Current v5 tree |
| ----------- | -------------- | --------------- |
| `bb-rn.js` | `packages/mobile/aztec/bb-rn.js/native/Rust` (4.3.0) | `packages/mobile/aztec/bb-rn.js/native/Rust-v5` (5.0.1) |
| `acvm_rn_js` | `packages/mobile/noir/acvm_rn_js/native/rust` (4.3.0) | `packages/mobile/noir/acvm_rn_js/native/rust-v5` (5.0.1) |
| `noirc_abi_rn` | `packages/mobile/noir/noirc_abi_rn/native/rust` (4.3.0) | `packages/mobile/noir/noirc_abi_rn/native/rust-v5` (5.0.1) |

Version bumps and Noir dependency updates must target `Rust-v5` or `rust-v5`. Do not update the frozen v4 crates during a v5 migration. The package-specific migration guides are [bb-rn-js.md](bb-rn-js.md), [acvm_rn_js.md](acvm_rn_js.md), and [noirc_abi_rn.md](noirc_abi_rn.md).

## Frozen v4 Packages and Wrappers

`packages/mobile/generations/v4/` contains the v4 dependency snapshot and its checks. Its installed packages are generated from pinned inputs. They are not shared with the current mobile workspace.

The application uses three wrappers for the v4 packages:

| Package | Role |
| ------- | ---- |
| `packages/mobile/aztec/foundation-v4/` | Uses the mobile native crypto implementations with v4 foundation types and schemas. |
| `packages/mobile/obsidion/prover-mobile-v4/` | Provides the v4 private-kernel prover package. |
| `packages/mobile/obsidion/sdk-mobile-v4/` | Exports the frozen v4 wallet, node client, contract service, and other services. |

Use these packages only for v4 compatibility, not for new v5 code. `packages/mobile/obsidion/l1-contracts-mobile/` is the current mobile wrapper for `@oxide/l1-contracts`. The former `l1-bridge-mobile` wrapper was removed with the old L1 bridge code.

## Metro Resolution

`packages/mobile/wallet-mobile/metroResolvers/generationV4Resolver.js` handles imports from `generations/v4`, `foundation-v4`, `prover-mobile-v4`, and `sdk-mobile-v4`. It resolves their `@aztec/*`, `@obsidion/*`, and `@oxide/*` imports from the v4 snapshot. Imports for native WASM replacements use the mobile JSI packages. Foundation crypto imports use `foundation-v4`.

After Metro resolves a module from the v4 tree, that module's imports also resolve from the v4 tree. If a v4 package is missing, resolution must return an error instead of using a v5 package.

## Startup

`packages/mobile/wallet-mobile/app/_layout.tsx` selects the generation. For v4, it calls `packages/mobile/wallet-mobile/src/platform/v4BootWallet.ts`. For v5, it calls `initializePXE` with object arguments:

```typescript
if (canonical?.stack === "v4") {
  const wallet = await createV4BootWallet({
    nodeUrl,
    dataDirectory,
    isTestAccount,
    prover,
    store,
    simulator,
    pendingTxStore,
    masterKeyProvider,
    network,
    contractOptions,
  })
  await initializePXE({ wallet })
} else {
  await initializePXE({ prover, store, simulator, pendingTxStore, masterKeyProvider })
}
```

`createV4BootWallet` loads `@obsidion/sdk-mobile-v4` only when v4 is selected. It creates the v4 node client and wallet, initializes the v4 `ContractService`, and configures the v4 services and artifacts used by the shared front-end code. The v5 startup path does not load the v4 packages.

When changing this code, test Metro resolution for both generations and keep the generation prefix in the store namespace. Do not import a frozen v4 runtime package into the v5 startup code.
