# Mobile Aztec Packages

This directory contains mobile-adapted versions of Aztec protocol packages, enabling the Obsidion
wallet to run natively on iOS devices. The goal is to bring full Aztec privacy features to mobile by
replacing WASM-based components with native implementations via JSI.

For build instructions, see [docs/QUICK_START.md](./docs/QUICK_START.md).

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                  Wallet Mobile (React Native)               │
└─────────────────────────────────────────────────────────────┘
                            │
┌─────────────────────────────────────────────────────────────┐
│                     PXE Service (On-Device)                 │
│  createPXE(node, config, { prover, store })  ← injected     │
└─────────────────────────────────────────────────────────────┘
          │                    │                    │
┌──────────────────┐  ┌──────────────────┐  ┌────────────────┐
│  BBRNPrivate     │  │  ACVMRNSimulator │  │  OPSqliteKV    │
│  KernelProver    │  │                  │  │  Store         │
└──────────────────┘  └──────────────────┘  └────────────────┘
          │                    │
┌──────────────────┐  ┌──────────────────┐
│  bb-rn.js        │  │  acvm_rn_js      │
│  (JSI → Rust)    │  │  (JSI → Rust)    │
└──────────────────┘  └──────────────────┘
          │                    │
┌──────────────────┐  ┌──────────────────┐
│  bb_rs           │  │  ACVM Rust       │
│  (Rust FFI)      │  │  (noir-lang)     │
└──────────────────┘  └──────────────────┘
          │
┌──────────────────┐
│  Barretenberg    │
│  (C++)           │
└──────────────────┘
```

**Key components:**

- **JSI (JavaScript Interface)**: Zero-copy data transfer between JavaScript and native code
- **bb-rn.js**: Handles msgpack parsing and data preparation in Rust
- **bb_rs**: Rust FFI layer that calls C++ Barretenberg via bindings (upstream:
  [zkpassport/aztec-packages](https://github.com/zkpassport/aztec-packages/tree/pr/obsidion-mobile-devnet/barretenberg/bb_rs))
- **acvm_rn_js / noirc_abi_rn**: Pure Rust implementations from noir-lang

Note: `bb-rn.js` and `bb_rs` could potentially be merged into a single crate in the future.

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
| `foundation`     | Yes   | Not injectable, sync/async, import/export      | [FOUNDATION.md](./docs/FOUNDATION.md)     |
| `bb.js`          | Yes   | Not injectable, uses WASM                      | [BBJS.md](./docs/BBJS.md)                 |
| `pxe`            | Yes   | Sync/async, import/export, non-mobile refactor | [PXE.md](./docs/PXE.md)                   |
| `simulator`      | Yes   | Not injectable                                 | [SIMULATOR.md](./docs/SIMULATOR.md)       |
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

| Package                                                             | Implements            | Documentation                 |
| ------------------------------------------------------------------- | --------------------- | ----------------------------- |
| [`aztec-react-native-prover`](./obsidion/aztec-react-native-prover) | `PrivateKernelProver` | [PROVER.md](./docs/PROVER.md) |
| [`aztec-sqlite-store`](./obsidion/aztec-sqlite-store)               | `AztecAsyncKVStore`   | [STORE.md](./docs/STORE.md)   |

### Aztec Forks

| Package                            | Upstream            | Documentation                         |
| ---------------------------------- | ------------------- | ------------------------------------- |
| [`foundation`](./aztec/foundation) | `@aztec/foundation` | [FOUNDATION.md](./docs/FOUNDATION.md) |
| [`simulator`](./aztec/simulator)   | `@aztec/simulator`  | [SIMULATOR.md](./docs/SIMULATOR.md)   |
| [`pxe`](./aztec/pxe)               | `@aztec/pxe`        | [PXE.md](./docs/PXE.md)               |

### Wrapper Packages

These bridge the main workspace and mobile workspace:

| Package                                                       | Purpose                                            |
| ------------------------------------------------------------- | -------------------------------------------------- |
| [`front-core-mobile`](./obsidion/front-core-mobile)           | Re-exports `@obsidion/front-core` with mobile deps |
| [`aztec-contracts-mobile`](./obsidion/aztec-contracts-mobile) | Re-exports `@obsidion/sdk` with mobile deps        |

---

## How It Works

The mobile PXE accepts injectable prover and store implementations:

```typescript
// wallet-mobile/App.tsx
import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@aztec/simulator/client"
import { createStore } from "@obsidion/aztec-sqlite-store"

const simulator = new ACVMRNSimulator()
const prover = new BBRNPrivateKernelProver(simulator)
const store = await createStore("pxe_data", config, logger)

await initializePXE(prover, store)
```

This allows the PXE fork to remain minimal—it only needs to import `ACVMRNSimulator` for mobile
compatibility. The prover and store are injected at runtime.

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
│   ├── foundation/                       # @aztec/foundation fork
│   ├── simulator/                        # @aztec/simulator fork
│   └── pxe/                              # @aztec/pxe fork
│
├── noir/                                 # Noir native modules
│   ├── acvm_rn_js/                       # @aztec/noir-acvm_js replacement
│   └── noirc_abi_rn/                     # @aztec/noir-noirc_abi replacement
│
├── obsidion/                             # Standalone + wrapper packages
│   ├── aztec-react-native-prover/        # PrivateKernelProver impl
│   ├── aztec-sqlite-store/               # AztecAsyncKVStore impl
│   ├── front-core-mobile/                # Wrapper for @obsidion/front-core
│   └── aztec-contracts-mobile/           # Wrapper for @obsidion/sdk
│
├── wallet-mobile/                        # React Native app
│   ├── App.tsx
│   ├── src/
│   └── ios/
│
├── docs/                                 # Documentation
│   ├── QUICK_START.md
│   ├── METRO_AND_POLYFILLS.md
│   ├── BBJS.md
│   ├── FOUNDATION.md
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

The `pnpm.overrides` in `package.json` ensures all `@aztec/*` imports resolve to mobile forks:

```json
{
  "pnpm": {
    "overrides": {
      "@aztec/foundation": "workspace:*",
      "@aztec/simulator": "workspace:*",
      "@aztec/pxe": "workspace:*",
      "@aztec/bb.js": "workspace:*",
      "@aztec/noir-acvm_js": "workspace:*",
      "@aztec/noir-noirc_abi": "workspace:*"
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
| [SIMULATOR.md](./docs/SIMULATOR.md)                     | Simulator fork and ACVMRNSimulator         |
| [PXE.md](./docs/PXE.md)                                 | PXE fork details                           |
| [PROVER.md](./docs/PROVER.md)                           | React Native prover implementation         |
| [STORE.md](./docs/STORE.md)                             | SQLite store implementation                |
| [ACVM_RN.md](./docs/ACVM_RN.md)                         | ACVM JSI native module                     |
| [NOIRC_ABI_RN.md](./docs/NOIRC_ABI_RN.md)               | Noir ABI JSI native module                 |

---

## Platform Support

- **iOS:** Fully supported (ARM64 device + simulator)
- **Android:** Not yet implemented
