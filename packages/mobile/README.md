# Mobile Aztec Packages

This directory contains mobile-adapted versions of Aztec protocol packages, enabling the Obsidion
wallet to run natively on iOS devices. The goal is to bring full Aztec privacy features to mobile by
replacing WASM-based components with native implementations via JSI.

For build instructions, see [docs/QUICK_START.md](./docs/QUICK_START.md).

---

## Architecture Overview

The core challenge of bringing Aztec to mobile is **WASM elimination**. The Aztec stack relies
heavily on WebAssembly for cryptographic operations, but WASM execution in React Native is either
unsupported or prohibitively slow. Three critical packages—`@aztec/noir-acvm_js`,
`@aztec/noir-noirc_abi`, and `@aztec/bb.js`—ship with WASM binaries that power circuit execution,
ABI encoding, and zero-knowledge proving respectively.

Among these, `@aztec/bb.js` (Barretenberg) is the most performance-critical. It handles all proving
operations: generating client IVC proofs for private kernel circuits, computing cryptographic
primitives like Poseidon hashes and Pedersen commitments, and performing elliptic curve operations
on BN254 and Grumpkin curves. Running these operations through a WASM interpreter would make proving
times impractical for mobile users—what takes seconds natively could take minutes or timeout
entirely.

Our solution replaces WASM with **native Rust implementations exposed via JSI (JavaScript
Interface)**. JSI enables zero-copy data transfer between JavaScript and native code, eliminating
the serialization overhead that would otherwise bottleneck cryptographic operations. For `bb.js`, we
created `bb-rn.js`, which bridges to a native Rust layer built on top of `barretenberg-rs` and its
FFI backend for the underlying Barretenberg C++ library. For the Noir packages, we leverage the
existing Rust implementations from `noir-lang` (`acvm` and `noirc_abi`) and expose them through
`acvm_rn_js` and `noirc_abi_rn`.

Beyond WASM replacement, we also developed a **mobile-compatible key-value store** implementing
Aztec's `AztecAsyncKVStore` interface. The upstream PXE uses LMDB for persistence, which isn't
available on mobile. Our `aztec-sqlite-store` package provides an equivalent implementation backed
by SQLite (via `op-sqlite`), enabling the PXE to persist notes, nullifiers, and synchronization
state on-device.

The result is a fully native Aztec proving stack that runs entirely on-device, maintaining the same
privacy guarantees as the web wallet while achieving performance suitable for mobile interaction
patterns.

```
┌───────────────────────────────────────────────────────────────────────────────┐
│                         Wallet Mobile (React Native)                          │
└───────────────────────────────────────────────────────────────────────────────┘
                                       │
┌───────────────────────────────────────────────────────────────────────────────┐
│                           PXE Service (On-Device)                             │
│             Native prover, simulator, and store injected at runtime           │
└───────────────────────────────────────────────────────────────────────────────┘
          │                    │                    │                    │
┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐  ┌─────────────┐
│  BBRNPrivate     │  │  ACVMRNSimulator │  │  NoircAbiRN      │  │ OPSqliteKV  │
│  KernelProver    │  │                  │  │                  │  │ Store       │
└──────────────────┘  └──────────────────┘  └──────────────────┘  └─────────────┘
          │                    │                    │
┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐
│  bb-rn.js        │  │  acvm_rn_js      │  │  noirc_abi_rn    │
│  (JSI → Rust)    │  │  (JSI → Rust)    │  │  (JSI → Rust)    │
└──────────────────┘  └──────────────────┘  └──────────────────┘
          │                    │                    │
┌──────────────────┐  ┌────────────────────────────────────────┐
│ barretenberg-rs  │  │           noir-lang (Rust)             │
│  (FFI backend)   │  │         acvm    │    noirc_abi         │
└──────────────────┘  └────────────────────────────────────────┘
          │
┌──────────────────┐
│  Barretenberg    │
│  (C++)           │
└──────────────────┘
```

**Key components:**

- **JSI (JavaScript Interface)**: React Native's low-level interface for synchronous, zero-copy
  communication between JavaScript and native code
- **bb-rn.js**: TypeScript/Rust hybrid that handles msgpack parsing and data preparation before
  calling native code
- **barretenberg-rs**: Rust crate that exposes Barretenberg's `bbapi` through the FFI backend used
  by `bb-rn.js`
- **acvm_rn_js / noirc_abi_rn**: Native JSI replacements for the upstream WASM packages, built on
  the same underlying Rust crates from noir-lang

Note: `bb-rn.js` currently relies on a patched `barretenberg-rs` because upstream BN254 G2 msgpack
serialization is still incomplete.

---

## Package Overview

### Why Fork vs Standalone?

Not all packages require forking. We use these criteria to decide:

| Reason                  | Description                                                         |
| ----------------------- | ------------------------------------------------------------------- |
| **Not injectable**      | Upstream doesn't allow swapping implementation via options          |
| **Sync/async mismatch** | JSI requires async calls, but upstream uses sync internally         |
| **Import/export issue** | Need to add/modify exports for mobile compatibility                 |
| **Non-mobile refactor** | Changes for events, logging, or optimizations not suitable upstream |
| **Uses WASM**           | Must replace WASM with native implementation                        |

### Package Classification

| Package          | Fork? | Reason                                         | Documentation                             |
| ---------------- | ----- | ---------------------------------------------- | ----------------------------------------- |
| `foundation`     | Yes   | JSI async crypto, mobile logging               | [FOUNDATION.md](./docs/FOUNDATION.md)     |
| `bb.js`          | Yes   | Not injectable, uses WASM                      | [BBJS.md](./docs/BBJS.md)                 |
| `pxe`            | Yes   | Proving progress UX, perf logging, config export tweaks | [PXE.md](./docs/PXE.md)         |
| `simulator`      | No    | Implements `CircuitSimulator` interface        | [SIMULATOR.md](./docs/SIMULATOR.md)       |
| `prover`         | No    | Implements `PrivateKernelProver` interface     | [PROVER.md](./docs/PROVER.md)             |
| `kv-store`       | No    | Implements `AztecAsyncKVStore` interface       | [STORE.md](./docs/STORE.md)               |
| `noir-acvm_js`   | Yes   | Uses WASM                                      | [ACVM_RN.md](./docs/ACVM_RN.md)           |
| `noir-noirc_abi` | Yes   | Uses WASM                                      | [NOIRC_ABI_RN.md](./docs/NOIRC_ABI_RN.md) |

### Native JSI Modules

These packages replace upstream WASM with native Rust via JSI:

| Package                               | Replaces                | Documentation                             |
| ------------------------------------- | ----------------------- | ----------------------------------------- |
| [`bb-rn.js`](./aztec/bb-rn.js)        | `@aztec/bb.js`          | [BBJS.md](./docs/BBJS.md)                 |
| [`acvm_rn_js`](./noir/acvm_rn_js)     | `@aztec/noir-acvm_js`   | [ACVM_RN.md](./docs/ACVM_RN.md)           |
| [`noirc_abi_rn`](./noir/noirc_abi_rn) | `@aztec/noir-noirc_abi` | [NOIRC_ABI_RN.md](./docs/NOIRC_ABI_RN.md) |

### Standalone Packages

These implement upstream interfaces without forking—injected into PXE at runtime:

| Package                                                                         | Implements            | Documentation                         |
| ------------------------------------------------------------------------------- | --------------------- | ------------------------------------- |
| [`aztec-react-native-prover`](./obsidion/aztec-react-native-prover)             | `PrivateKernelProver` | [PROVER.md](./docs/PROVER.md)         |
| [`aztec-react-native-simulator`](./obsidion/aztec-react-native-simulator)       | `CircuitSimulator`    | [SIMULATOR.md](./docs/SIMULATOR.md)   |
| [`aztec-sqlite-store`](./obsidion/aztec-sqlite-store)                           | `AztecAsyncKVStore`   | [STORE.md](./docs/STORE.md)           |

### Aztec Forks

| Package                            | Upstream            | Documentation                         |
| ---------------------------------- | ------------------- | ------------------------------------- |
| [`foundation`](./aztec/foundation) | `@aztec/foundation` | [FOUNDATION.md](./docs/FOUNDATION.md) |

`@aztec/pxe` is consumed straight from upstream npm; proving-progress emits live in
`@obsidion/aztec-react-native-prover`, `ObsidionWallet.sendTx`, and `ProvenTx.send`. See
[PXE.md](./docs/PXE.md) for the externalization rationale.

### Wrapper Packages

These bridge the main workspace and mobile workspace:

| Package                                                     | Purpose                                            |
| ----------------------------------------------------------- | -------------------------------------------------- |
| [`front-core-mobile`](./obsidion/front-core-mobile)         | Re-exports `@obsidion/front-core` with mobile deps |
| [`sdk-mobile`](./obsidion/sdk-mobile)                       | Re-exports `@obsidion/sdk` with mobile deps        |
| [`l1-bridge-mobile`](./obsidion/l1-bridge-mobile)           | Re-exports `@obsidion/l1-bridge` with mobile deps  |
| [`proving-progress-mobile`](./obsidion/proving-progress-mobile) | Re-exports `@obsidion/proving-progress` (root pkg) |

---

## How It Works

The mobile PXE initialization wires in native prover, simulator, and store implementations:

```typescript
// wallet-mobile/app/_layout.tsx
import { createLogger } from "@aztec/foundation/log"
import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { createStore } from "@obsidion/aztec-sqlite-store"

const simulator = new ACVMRNSimulator()
const prover = new BBRNPrivateKernelProver(simulator)
const storeLogger = createLogger("pxe:store:sqlite")
const store = await createStore(
  "pxe_data",
  { dataDirectory: currentNetwork.name },
  storeLogger,
)

await initializePXE(prover, store, simulator)
```

The app constructs the native prover, simulator, and store, then injects them into the shared PXE
initialization flow. PXE itself comes straight from upstream npm — only the components we inject
need mobile-specific implementations.

---

## Workspace Structure

This is a **separate pnpm workspace** nested within the main Obsidion wallet monorepo:

```
packages/mobile/
├── pnpm-workspace.yaml
├── package.json                          # Has pnpm.overrides
├── README.md
│
├── aztec/                                # Aztec package forks
│   ├── bb-rn.js/                         # @aztec/bb.js fork (JSI native)
│   └── foundation/                       # @aztec/foundation fork
│
├── noir/                                 # Noir native modules
│   ├── acvm_rn_js/                       # @aztec/noir-acvm_js replacement
│   └── noirc_abi_rn/                     # @aztec/noir-noirc_abi replacement
│
├── obsidion/                             # Standalone + wrapper packages
│   ├── aztec-react-native-prover/        # PrivateKernelProver impl
│   ├── aztec-react-native-simulator/     # CircuitSimulator impl
│   ├── aztec-sqlite-store/               # AztecAsyncKVStore impl
│   ├── react-native-keys/                # Secure master key storage via JSI
│   ├── front-core-mobile/                # Wrapper for @obsidion/front-core
│   ├── sdk-mobile/                       # Wrapper for @obsidion/sdk
│   ├── l1-bridge-mobile/                 # Wrapper for @obsidion/l1-bridge
│   └── proving-progress-mobile/          # Wrapper for @obsidion/proving-progress
│
├── wallet-mobile/                        # Expo / React Native app
│   ├── app/                              # Expo Router entrypoints
│   ├── modules/                          # Native Expo modules
│   ├── src/                              # App source, backend adapters, polyfills
│   ├── maestro/                          # Maestro flows and screenshots
│   └── ios/
│
├── bb-rn-tester/                         # bb-rn.js parity test app
│   ├── scripts/                          # Node.js fixture generator (upstream WASM)
│   ├── fixtures/                         # Generated JSON test vectors
│   └── src/                              # RN app that runs tests via JSI
│
├── docs/                                 # Documentation
│   ├── QUICK_START.md
│   ├── METRO_AND_POLYFILLS.md
│   ├── BBJS.md
│   ├── FOUNDATION.md
│   ├── GOOGLE_SIGNIN_IOS.md
│   ├── SIMULATOR.md
│   ├── PXE.md
│   ├── PROVER.md
│   ├── STORE.md
│   ├── ACVM_RN.md
│   └── NOIRC_ABI_RN.md
│
└── scripts/                              # Build scripts
    ├── download-crs.sh
    └── srs_downloader/
```

The `pnpm.overrides` in `package.json` ensure core `@aztec/*` imports resolve to mobile forks,
while shared Obsidion packages resolve to mobile wrappers:

```json
{
  "pnpm": {
    "overrides": {
      "@aztec/foundation": "workspace:*",
      "@aztec/noir-acvm_js": "workspace:*",
      "@aztec/noir-noirc_abi": "workspace:*",
      "@aztec/bb.js": "workspace:*",
      "@obsidion/front-core": "workspace:../obsidion/front-core-mobile",
      "@obsidion/sdk": "workspace:../obsidion/sdk-mobile",
      "@obsidion/l1-bridge": "workspace:../obsidion/l1-bridge-mobile",
      "@obsidion/proving-progress": "workspace:../obsidion/proving-progress-mobile"
    }
  }
}
```

---

## Metro Bundler & Polyfills

The Metro configuration is complex due to:

1. **Nested pnpm workspace**: Requires careful resolution across mobile and root workspaces
2. **Aztec incompatibilities**: Many packages use Node.js APIs (`fs`, `crypto`, `net`) not available
   in React Native
3. **WASM replacement**: Native modules require special resolution handling

Key configuration files:

- `wallet-mobile/metro.config.js` - Aliases, polyfills, blockList, watchFolders
- `wallet-mobile/metroResolvers/index.js` - Custom resolver for special cases
- `wallet-mobile/mocks/` - Mock implementations for Node.js modules
- `wallet-mobile/src/polyfills.ts` - Runtime global polyfills

See [METRO_AND_POLYFILLS.md](./docs/METRO_AND_POLYFILLS.md) for detailed documentation.

---

## Documentation

| Document                                                | Description                                |
| ------------------------------------------------------- | ------------------------------------------ |
| [QUICK_START.md](./docs/QUICK_START.md)                 | Build instructions and setup guide         |
| [METRO_AND_POLYFILLS.md](./docs/METRO_AND_POLYFILLS.md) | Metro config, resolvers, and Node.js mocks |
| [BBJS.md](./docs/BBJS.md)                               | bb-rn.js JSI module and upstream diff      |
| [FOUNDATION.md](./docs/FOUNDATION.md)                   | Foundation fork details                    |
| [GOOGLE_SIGNIN_IOS.md](./docs/GOOGLE_SIGNIN_IOS.md)     | Native Google Sign-In setup for iOS        |
| [SIMULATOR.md](./docs/SIMULATOR.md)                     | Simulator fork and ACVMRNSimulator         |
| [PXE.md](./docs/PXE.md)                                 | PXE fork details                           |
| [PROVER.md](./docs/PROVER.md)                           | React Native prover implementation         |
| [STORE.md](./docs/STORE.md)                             | SQLite store implementation                |
| [ACVM_RN.md](./docs/ACVM_RN.md)                         | ACVM JSI native module                     |
| [NOIRC_ABI_RN.md](./docs/NOIRC_ABI_RN.md)               | Noir ABI JSI native module                 |

---

## Testing

### bb-rn-tester (WASM vs JSI parity)

A standalone React Native app that verifies all `bb-rn.js` native methods produce identical outputs
to the upstream WASM `@aztec/bb.js`. Covers 40+ test vectors across pedersen, poseidon2, blake2s,
AES, grumpkin, secp256k1, ECDSA, schnorr, and BN254 operations.

```bash
cd bb-rn-tester/scripts && pnpm install && pnpm generate
cd .. && pnpm ios
# Tap "Run Tests"
```

> **This test suite must be run after every version bump.** It catches serialization mismatches,
> API changes, and native implementation bugs between the WASM and JSI implementations.

---

## Platform Support

- **iOS:** Fully supported (ARM64 device + simulator)
- **Android:** Not yet implemented
