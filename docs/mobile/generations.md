---
title: Mobile Protocol Generations
---
# Mobile Protocol Generations

The mobile app can boot a frozen Aztec v4 stack or the current v5 stack in one React Native bundle. Keeping both generations physically separate is load-bearing: Aztec types, RPC methods, contract artifacts, proving keys, and Noir serialization formats cannot be mixed across generations.

## Native JSI Rust Trees

Each WASM-replacement package keeps two Rust crates. The unsuffixed tree is frozen at v4.3.0 for compatibility; active v5 work belongs in the `-v5` tree. The committed current-generation native crates are v5.0.1 even when the wider repository has moved to a later Aztec package release.

| JSI package | Frozen v4 tree | Current v5 tree |
| ----------- | -------------- | --------------- |
| `bb-rn.js` | `packages/mobile/aztec/bb-rn.js/native/Rust` (4.3.0) | `packages/mobile/aztec/bb-rn.js/native/Rust-v5` (5.0.1) |
| `acvm_rn_js` | `packages/mobile/noir/acvm_rn_js/native/rust` (4.3.0) | `packages/mobile/noir/acvm_rn_js/native/rust-v5` (5.0.1) |
| `noirc_abi_rn` | `packages/mobile/noir/noirc_abi_rn/native/rust` (4.3.0) | `packages/mobile/noir/noirc_abi_rn/native/rust-v5` (5.0.1) |

Version bumps and Noir dependency updates must target `Rust-v5` or `rust-v5`. Do not update the frozen unsuffixed crates as part of a v5 migration. The package-specific migration guides are [bb-rn-js.md](bb-rn-js.md), [acvm_rn_js.md](acvm_rn_js.md), and [noirc_abi_rn.md](noirc_abi_rn.md).

## Frozen v4 Packages and Wrappers

`packages/mobile/generations/v4/` owns the reproducible v4 dependency snapshot and its generation checks. Its installed package tree is generated from the pinned inputs rather than shared with the current mobile workspace.

Three source wrappers form the seam between that snapshot and the application:

| Package | Role |
| ------- | ---- |
| `packages/mobile/aztec/foundation-v4/` | Grafts the mobile native crypto implementations onto v4 foundation types and schemas. |
| `packages/mobile/obsidion/prover-mobile-v4/` | Provides the v4-origin private-kernel prover package boundary. |
| `packages/mobile/obsidion/sdk-mobile-v4/` | Exposes the frozen v4 wallet, node client, contract service, and services to the boot path. |

These are compatibility packages, not alternatives for new v5 code. `packages/mobile/obsidion/l1-contracts-mobile/` is the current mobile wrapper for `@oxide/l1-contracts`; the former `l1-bridge-mobile` wrapper was retired with the legacy bridge stack.

## Metro Resolution Boundary

`packages/mobile/wallet-mobile/metroResolvers/generationV4Resolver.js` keeps imports generation-pure. It activates only for modules originating in `generations/v4`, `foundation-v4`, `prover-mobile-v4`, or `sdk-mobile-v4`, then resolves versioned `@aztec/*`, `@obsidion/*`, and `@oxide/*` imports through the v4 snapshot. Native WASM replacements are redirected to the mobile JSI fork shadow, and the foundation crypto subpaths use the v4 graft.

The origin check is transitive: once Metro resolves into the v4 tree, imports made by that module remain in the v4 tree. A missing v4 package must fail loudly rather than silently falling through to a shared v5 copy.

## Boot Boundary

The live generation is selected in `packages/mobile/wallet-mobile/app/_layout.tsx`. A v4 manifest delegates wallet construction to `packages/mobile/wallet-mobile/src/platform/v4BootWallet.ts`; the current generation uses the normal v5 `initializePXE` object arguments:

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

`createV4BootWallet` lazily loads `@obsidion/sdk-mobile-v4`, creates the v4 node client and wallet, initializes the v4 `ContractService`, and installs v4-aware service and artifact factories for the shared front-end layer. Lazy loading prevents a v5 boot from evaluating the frozen dependency tree.

When changing this boundary, verify both generation origins in Metro and keep the store namespace generation-prefixed. Never import a frozen v4 runtime package directly into the ordinary v5 boot path.
