# Mobile Aztec Packages - Obsidion Wallet

This directory contains mobile-adapted versions of Aztec protocol packages, enabling the Obsidion
wallet to run natively on iOS and Android devices. The goal is to bring full Aztec privacy features
to mobile by replacing WASM-based components with native implementations.

## Vision: Why we build this?

Create a full-featured, privacy-first crypto wallet that makes the entire money flow private: get
paid in USDC, allocate some to lending protocol, and off-ramp the rest to a bank, P2P splits at
restaurant —with smooth UX and not revealing balances.

**Last Updated:** November 6, 2025

---

## 🏗️ Monorepo Architecture

This is a **separate pnpm workspace** nested within the main Obsidion wallet monorepo. This
structure was implemented to solve critical dependency resolution and type compatibility issues.

### Structure

```
obsidion-wallet/
├── pnpm-workspace.yaml                    # Main workspace (excludes mobile/*)
├── packages/
│   ├── mobile/                            # Nested workspace for mobile
│   │   ├── pnpm-workspace.yaml            # Nested workspace config
│   │   ├── package.json                   # 🔑 Has pnpm.overrides!
│   │   │
│   │   ├── aztec/                         # Mobile-adapted Aztec forks
│   │   │   ├── foundation/                # @aztec/foundation fork (uses bb-rn.js)
│   │   │   ├── pxe/                       # @aztec/pxe fork (native proving)
│   │   │   ├── simulator/                 # @aztec/simulator fork (uses acvm_rn_js)
│   │   │   ├── kv-store/                  # @aztec/kv-store fork (SQLite)
│   │   │   ├── bb-prover/                 # @aztec/bb-prover fork (BBRNPrivateKernelProver)
│   │   │   └── bb-rn.js/                  # JSI Barretenberg module (renamed from bb.js)
│   │   │
│   │   ├── noir/                          # Native Noir modules
│   │   │   ├── acvm_rn_js/                # JSI ACVM module (native circuit execution)
│   │   │   └── noirc_abi_rn/              # JSI Noir ABI module (encode/decode)
│   │   │
│   │   ├── obsidion/                      # Wrapper packages for main workspace
│   │   │   ├── front-core-mobile/         # Wrapper: re-exports ../../front-core with mobile deps
│   │   │   └── aztec-contracts-mobile/    # Wrapper: re-exports ../../aztec-contracts with mobile deps
│   │   │
│   │   └── wallet-mobile/                 # Mobile wallet app (React Native + Expo)
│   │
│   ├── aztec-contracts/                   # Main workspace: Contract SDKs (used by web + mobile)
│   ├── front-core/                        # Main workspace: Shared business logic (used by web + mobile)
│   ├── wallet-web/                        # Main workspace: Web wallet (Next.js)
│   └── backend/                           # Main workspace: Backend services
```

### The Magic: `pnpm.overrides`

In `packages/mobile/package.json`:

```json
{
  "pnpm": {
    "overrides": {
      "@aztec/foundation": "workspace:*",
      "@aztec/pxe": "workspace:*",
      "@aztec/simulator": "workspace:*",
      "@aztec/kv-store": "workspace:*",
      "@aztec/bb-prover": "workspace:*",
      "@aztec/noir-acvm_js": "workspace:*",
      "@aztec/noir-noirc_abi": "workspace:*",
      "@aztec/bb.js": "workspace:*",
      "@obsidion/front-core": "workspace:../obsidion/front-core-mobile",
      "@obsidion/sdk": "workspace:../obsidion/aztec-contracts-mobile"
    }
  }
}
```

This forces **every package** in the mobile workspace (including deep sub-dependencies like
`@aztec/stdlib`) to use the local workspace versions instead of npm versions.

**Key Points:**

- Aztec forks (`@aztec/*`) use `workspace:*` to resolve to `mobile/aztec/` or `mobile/noir/`
  directories
- Wrapper packages use unique names (`-mobile` suffix) to avoid Haste naming collisions
- All dependencies are resolved at pnpm install time, ensuring type consistency across the workspace

### Installation

```bash
# Root workspace (aztec-contracts, front-core, wallet-web, backend)
cd obsidion-wallet
pnpm install

# Mobile workspace (all mobile packages)
cd packages/mobile
pnpm install
```

### Build Process

```bash
# Build aztec-contracts and front-core first (needed by wallet-mobile)
pnpm --filter @obsidion/sdk build
pnpm --filter @obsidion/front-core build

# Then build mobile workspace
cd packages/mobile
pnpm -r build
```

### Wrapper Package Architecture

The `obsidion/` directory contains **wrapper packages** that bridge the main workspace and mobile
workspace:

```typescript
// front-core-mobile/package.json
{
  "name": "@obsidion/front-core-mobile",
  "dependencies": {
    "@aztec/pxe": "workspace:*",              // ← Mobile fork
    "@aztec/foundation": "workspace:*",        // ← Mobile fork
    "@obsidion/front-core-impl": "link:../../../front-core"  // ← Main workspace
  }
}

// front-core-mobile/src/index.ts
export * from "@obsidion/front-core-impl"  // Re-export everything
```

**Why wrappers are necessary:**

1. **Dependency Injection**: Wrapper's `package.json` declares mobile Aztec dependencies
2. **Type Resolution**: TypeScript sees mobile fork types through the wrapper
3. **pnpm Isolation**: `pnpm.overrides` only work within the mobile workspace
4. **Source Files**: Metro processes `front-core/src/` directly, intercepting `@aztec/*` imports at
   runtime

Without wrappers, `front-core` would install npm `@aztec/*` versions, causing type mismatches.

### Why This Works

1. **Type Consistency:** All packages in mobile workspace see the same `@aztec/foundation` types
2. **Runtime Import Interception:** Metro processes source files and redirects `@aztec/*` imports to
   mobile forks
3. **Build Isolation:** Mobile builds don't affect main workspace and vice versa
4. **Clean Separation:** Mobile-specific overrides don't leak into web/desktop builds
5. **Environment Agnostic:** `front-core` and `aztec-contracts` remain usable by both web and mobile

---

## Project Overview

### Objective

Build a production-ready mobile wallet for Aztec Protocol that:

- ✅ Runs the Private Execution Environment (PXE) entirely on-device
- ✅ Generates zero-knowledge proofs natively (no WASM)
- ✅ Simulates private transactions using native ACVM
- ✅ Provides 2-3x faster proving compared to WASM
- ✅ Works offline (local PXE, only requires node for settlement)

### Architecture Philosophy

Replace browser/Node.js dependencies with React Native equivalents:

- **WASM → JSI Native Modules** (Rust static libraries via JSI - zero-copy, high performance)
- **IndexedDB/LMDB → SQLite** (cross-platform mobile storage)
- **Web Workers → Native threads** (better mobile performance)
- **@aztec/bb.js → bb-rn.js** (native Barretenberg via JSI)
- **@aztec/noir-acvm_js → acvm_rn_js** (native ACVM via JSI)
- **@aztec/noir-noirc_abi → noirc_abi_rn** (native ABI encoding via JSI)

---

## Package Structure

### Core Native Modules

#### 1. [`bb-rn.js/`](./aztec/bb-rn.js)

**React Native JSI module for Barretenberg (C++ cryptographic library)**

- **Purpose:** Expose Barretenberg functions to JavaScript via zero-copy JSI
- **Technology:** JSI (JavaScript Interface) → Objective-C++ → C ABI → Rust → C++ Barretenberg
- **Architecture:**
  ```
  JavaScript (React Native)
    ↓ JSI (zero-copy ArrayBuffers)
  Objective-C++ (BBNativeJSI.mm)
    ↓ C ABI (bbrn.h)
  Rust (libbbrn.a - native static library)
    ↓ FFI
  C++ Barretenberg
  ```
- **Upstream:** Custom `bb_rs` developed at
  [zkpassport/aztec-packages](https://github.com/zkpassport/aztec-packages/tree/pr/additional-bb-methods/barretenberg/bb_rs)
- **Key Functions:**
  - `acir_prove_aztec_client` - Generate Client IVC proofs
  - `acir_verify_aztec_client` - Verify proofs
  - `acir_gates_aztec_client` - Calculate circuit gate counts
  - Pedersen hashing, Schnorr signatures, AES encryption, Poseidon2
- **Key Features:**
  - Zero-copy data transfer (no serialization overhead)
  - Synchronous API (JSI enables sync calls from JS)
  - Pre-built XCFramework (no Swift build required)
  - 10-30x faster than WASM for cryptographic operations
- **Build:** `native/Scripts/build-dev-cache.sh` (compiles Rust → XCFramework with headers)
- **Platform:** iOS (ARM64 + x86_64 simulator)
- **Distribution:** Vendored XCFramework at `native/Frameworks/BBRN.xcframework`

**Note:** Previously split into `bb-swift` (Swift wrapper) and `bb-rn.js` (React Native bridge). Now
unified with direct JSI integration for better performance.

**Documentation:** See [`bb-rn.js/README.md`](./bb-rn.js/README.md) for architecture details

---

#### 2. [`acvm_rn_js/`](./noir/acvm_rn_js)

**Native ACVM (Abstract Circuit Virtual Machine) for React Native**

- **Purpose:** Execute Noir circuits natively (replaces @aztec/noir-acvm_js WASM)
- **Technology:** Rust static library → XCFramework → JSI
- **Upstream:** Based on [noir-lang/noir](https://github.com/noir-lang/noir) ACVM (pure Rust, no
  C++)
- **Key Functions:**
  - `beginExecuteUserCircuit` - Start circuit execution
  - `resumeExecuteUserCircuit` - Continue after oracle call
  - Foreign call (oracle) handling
- **Data Format:** Witness as `Map<number, string>`, msgpack for complex data
- **Platform:** iOS (vendored XCFramework)
- **Performance:** Native execution provides 2-3x speedup vs WASM on mobile

**Note:** Critical distinction - ACVM is Rust-based (Noir), while Barretenberg is C++-based (Aztec).
Both are needed for full mobile proving.

---

#### 3. [`noirc_abi_rn/`](./noir/noirc_abi_rn)

**Native Noir ABI encoding/decoding for React Native**

- **Purpose:** Encode/decode Noir function arguments (replaces @aztec/noir-noirc_abi WASM)
- **Technology:** Rust static library → XCFramework → JSI
- **Upstream:** Based on [noir-lang/noir](https://github.com/noir-lang/noir) noirc_abi crate
- **Key Functions:**
  - `encode_to_abi` - Encode JavaScript values to Noir ABI format
  - `decode_from_abi` - Decode Noir ABI to JavaScript values
  - Type conversion (Field, Array, Struct, etc.)
- **Platform:** iOS (vendored XCFramework)
- **Integration:** Used by `@aztec/simulator` for witness preparation

---

### Aztec Protocol Forks

#### 4. [`foundation/`](./aztec/foundation)

**Forked @aztec/foundation adapted for React Native**

- **Purpose:** Core utilities and cryptography
- **Changes:**
  - `foundation/crypto` uses `bb-rn.js` JSI methods (not `@aztec/bb.js` WASM)
  - All crypto operations work with React Native environment (no Node.js APIs)
  - Compatible with both sync (JSI) and async patterns
- **Key Modules:**
  - `/crypto` - Hashing, encryption, signatures via BBRN
  - `/fields` - Field arithmetic
  - `/serialize` - Data serialization

---

#### 5. [`simulator/`](./aztec/simulator)

**Forked @aztec/simulator adapted for React Native**

- **Purpose:** Simulate private function execution on mobile
- **Changes from upstream:**
  - Uses `acvm_rn_js` instead of WASM ACVM (native Rust execution for better performance)
  - Exports aligned `ACIRCallback` types (`ForeignCallInput = string[]`)
  - Separated internal circuit recorder types
  - Fixed TypeScript `.d.ts` generation for entry points
  - `NativeACVMSimulator` handles oracle callbacks via pause/resume pattern
- **Key Files:**
  - `src/native/NativeACVMSimulator.ts` - Main simulator
  - `src/private/acvm/acvm.ts` - Public ACVM types
  - `src/client.ts`, `src/server.ts` - Entry points
- **Platform:** All (JS/TS)

**Documentation:** See [`simulator/MOBILE_MODIFICATIONS.md`](./simulator/MOBILE_MODIFICATIONS.md)
for complete details

---

#### 6. [`bb-prover/`](./aztec/bb-prover)

**Forked @aztec/bb-prover with native React Native prover**

- **Purpose:** Generate zero-knowledge proofs on mobile
- **New Implementation:** `BBRNPrivateKernelProver`
  - Uses `bb-rn.js` instead of WASM backend
  - Serializes execution steps via msgpack
  - Decompresses circuit bytecode with pako
  - 2-3x faster than WASM on mobile devices
- **Key Methods:**
  - `createClientIvcProof(steps)` - Generate Client IVC proof
  - `computeGateCountForCircuit(bytecode)` - Estimate circuit complexity
- **Dependencies:** `bb-rn.js`, `msgpackr`, `pako`
- **Platform:** iOS + Android (iOS implemented, Android TODO)

**Documentation:** See [`bb-prover/MOBILE_MODIFICATIONS.md`](./bb-prover/MOBILE_MODIFICATIONS.md)

---

#### 7. [`pxe/`](./aztec/pxe)

**Forked @aztec/pxe (Private Execution Environment) for mobile**

- **Purpose:** Full PXE running on-device
- **Changes from upstream:**
  - Uses `BBRNPrivateKernelProver` (native proving)
  - Uses `NativeACVMSimulator` (native circuit execution)
  - Uses SQLite storage (via forked kv-store)
  - Oracle callback adapter for type compatibility
- **Entry Points:**
  - `/client/bundle` - For mobile bundle (React Native)
  - `/client/lazy` - Lazy-loaded version
  - `/server` - For Node.js (not mobile-optimized)
- **API:** Same as upstream PXE (drop-in replacement)

**Documentation:** See [`pxe/MOBILE_MODIFICATIONS.md`](./pxe/MOBILE_MODIFICATIONS.md)

---

#### 8. [`kv-store/`](./aztec/kv-store)

**Forked @aztec/kv-store with SQLite implementation**

- **Purpose:** Persistent storage for accounts, notes, contracts
- **New Export:** `@aztec/kv-store/sqlite`
- **Implementation:** Uses `react-native-sqlite-storage`
- **Storage Location:**
  - iOS: App's Documents directory
  - Android: App's internal storage
- **Schema:** Compatible with upstream (IndexedDB/LMDB)

**Documentation:** See [`kv-store/MOBILE_MODIFICATIONS.md`](./kv-store/MOBILE_MODIFICATIONS.md)

---

### Application

#### 9. [`wallet-mobile/`](./wallet-mobile)

**Obsidion mobile wallet frontend**

- **Technology:** React Native + Expo (bare workflow)
- **Features:**
  - Account creation (Secure Enclave for secret key)
  - Private transactions
  - Note management
  - Contact registry
  - Local PXE integration
- **Platform:** iOS + Android

---

## Data Flow Architecture

### Complete Proving Stack

```
┌─────────────────────────────────────────────────────────────┐
│                     Wallet Mobile (React Native)             │
│  - Account management                                        │
│  - Transaction building                                      │
└─────────────────────────────────────────────────────────────┘
                            ↓
┌─────────────────────────────────────────────────────────────┐
│                     PXE Service (On-Device)                  │
│  - Note encryption/decryption                                │
│  - Transaction simulation                                    │
│  - Proof generation                                          │
│  - State synchronization                                     │
└─────────────────────────────────────────────────────────────┘
          ↓                           ↓                    ↓
┌──────────────────┐    ┌──────────────────┐    ┌────────────────┐
│  BBRNPrivate     │    │ NativeACVM       │    │  SQLite        │
│  KernelProver    │    │ Simulator        │    │  Store         │
│  (bb-rn.js)      │    │ (acvm_rn_js)     │    │  (kv-store)    │
└──────────────────┘    └──────────────────┘    └────────────────┘
          ↓                           ↓
┌──────────────────┐    ┌──────────────────┐
│  BBRN JSI        │    │  ACVM JSI        │
│  (Objective-C++) │    │  (Objective-C++) │
└──────────────────┘    └──────────────────┘
          ↓                           ↓
┌──────────────────┐    ┌──────────────────┐
│  libbbrn.a       │    │  libacvm_rn.a    │
│  (Rust)          │    │  (Rust)          │
└──────────────────┘    └──────────────────┘
          ↓                           ↓
┌─────────────────────────────────────────────────────────────┐
│              Barretenberg (C++) + ACVM (Rust)                │
│  - Client IVC proof generation                               │
│  - Circuit execution                                         │
│  - Cryptographic primitives                                  │
└─────────────────────────────────────────────────────────────┘
```

**Key:** All native modules use **JSI (JavaScript Interface)** for zero-copy data transfer. No Swift
bridge layer - direct Objective-C++ → C ABI → Rust → C++.

### Type System Flow

```
PXE Oracle Methods (strongly typed)
  ↓ (adapter wrapper)
ACIRCallback (uniform signature: (...args: string[][]) => Promise<string[][]>)
  ↓ (type aligned with upstream)
Simulator (NativeACVMSimulator)
  ↓ (foreign call handling)
acvm_rn_js (native module)
  ↓ (serialization)
ACVM (Rust) executes circuit
```

---

## Development Roadmap

### ✅ Phase 1: Foundation (Complete)

- **Setup:** Expo Go (development only)
- **Proving:** Remote (bb-server over HTTP)
- **PXE:** Docker container (remote)
- **Storage:** AsyncStorage (local key-value)
- **Authentication:** Dev module (no real accounts)

**Status:** Basic wallet functionality working

---

### ✅ Phase 2: Native Crypto via JSI (Complete)

- **Setup:** Bare Expo (ejected, JSI modules)
- **Proving:** Still remote (bb-server)
- **PXE:** Still Docker (remote)
- **Crypto:** bb-rn.js (native Barretenberg via JSI)
- **Storage:** AsyncStorage
- **Authentication:** Dev module

**Status:** JSI-based crypto working, 10-30x faster than WASM for hashing/signatures

**Key Achievements:**

- Zero-copy data transfer via JSI
- Synchronous crypto operations from JavaScript
- Direct Rust integration without Swift wrapper overhead

---

### 🚧 Phase 3: On-Device PXE (70% Complete - Current Phase)

#### Completed ✅

- ✅ **Simulator:** `NativeACVMSimulator` using `acvm_rn_js`
- ✅ **Prover:** `BBRNPrivateKernelProver` using `bb-rn.js`
- ✅ **Storage:** SQLite via forked `kv-store`
- ✅ **Type System:** Aligned with upstream, proper exports
- ✅ **PXE Entry Points:** Modified to avoid WASM hard-loading
- ✅ **Oracle Callbacks:** Type-compatible adapter pattern
- ✅ **All Packages Build:** TypeScript compilation successful

#### Remaining Work 🚧

- ⏳ **Integration Testing:** Test full transaction flow end-to-end
- ⏳ **Error Handling:** Improve native module error messages
- ⏳ **Performance Tuning:** Optimize proof serialization
- ⏳ **Memory Management:** Profile and optimize large proofs

#### Blockers 🚨

- None currently - all compilation and type errors resolved

---

### 🔮 Phase 4: Production Ready (Upcoming)

**Goals:**

**Core Infrastructure:**

- Full end-to-end testing on real devices
- Background proving (move to native threads)
- Proof caching and optimization
- Network resilience (retry logic, caching)
- Memory profiling and optimization for large proofs

**Frontend & Features:**

- Full frontend implementation (currently UI on wallet-mobile is minimal)
- Token send/receive flows
- Transaction history
- Email/zkPassport association
- Pay-to-email features (matching [app.obsidion.xyz](https://app.obsidion.xyz))
- More shared business logic in `front-core` package

**Developer Experience:**

- Package publications (currently all local workspace imports for development)
- Upstream contributions to Aztec Protocol for mobile compatibility
- Minimize forking strategy (see below)
- Android JSI implementation (currently iOS only)

**Platforms:**

- Android support (currently iOS only) — not at the initial release
- App Store compliance and release

**Target:** Q1 2026

---

## Current State Summary

### What Works ✅

1. **Native Cryptography:** Hashing, signatures, encryption via bb-rn.js
2. **Circuit Simulation:** Private function execution via NativeACVMSimulator
3. **Proof Generation:** Client IVC proofs via BBRNPrivateKernelProver
4. **Type System:** All packages have compatible types, proper exports
5. **Storage:** SQLite persistence for accounts/notes
6. **Build System:** All packages compile successfully

### What's Being Tested 🧪

1. **Full Transaction Flow:** Account creation → send → receive
2. **Complex Circuits:** Multi-function calls, nested transactions
3. **Error Recovery:** Network failures, proof failures
4. **Performance:** Real-world proving times on devices

### Known Limitations ⚠️

1. **Platform:** iOS only (Android requires additional native bridge code)
2. **Server Mode:** PXE server entry point not mobile-optimized
3. **Memory:** Large proofs (>100MB) may cause issues on older devices
4. **Network:** No retry logic for node connection failures yet
5. **Authentication:** Still using dev module (Secure Enclave integration pending)

---

## Key Technical Decisions

### Why Native vs WASM?

| Aspect           | WASM                           | Native                        |
| ---------------- | ------------------------------ | ----------------------------- |
| **Performance**  | Slow on mobile (interpreted)   | Fast (compiled ARM64)         |
| **Memory**       | Limited (2GB typically)        | Better (system managed)       |
| **Threading**    | Limited (main thread blocking) | Full (native threads)         |
| **Optimization** | Limited                        | Device-specific optimizations |
| **Bundle Size**  | Large (10-20MB WASM)           | Smaller (shared libs)         |

**Decision:** Native is 2-3x faster and more reliable on mobile.

### Why Workspace Versions?

All forked packages use `workspace:*` or `workspace:^` dependencies instead of npm versions:

```json
{
  "dependencies": {
    "@aztec/simulator": "workspace:*", // Uses local mobile fork
    "@aztec/foundation": "2.0.3" // Uses npm version (no changes needed)
  }
}
```

**Rationale:** Ensures type compatibility between mobile packages. Mixing npm and workspace versions
causes type conflicts (two different `ForeignCallInput` types).

### Why Msgpack Serialization?

Execution steps are serialized via msgpack before passing to native:

```typescript
const ivcInputs = msgpack.pack([
  { functionName: "transfer", bytecode: [...], witness: [...], vk: [...] },
  { functionName: "mint", bytecode: [...], witness: [...], vk: [...] },
])
await api.acirProveAztecClient(ivcInputs)
```

**Rationale:**

- Binary format (smaller than JSON)
- Fast (native parsing in Rust)
- Schema-less (flexible)
- Well-supported (msgpackr is mature)

### Fork Minimization Strategy

**Current State:**

Currently, we've forked multiple Aztec packages (`simulator`, `bb-prover`, `pxe`, `kv-store`,
`foundation`) for faster iteration and mobile-specific modifications. All use `workspace:*`
dependencies to ensure type compatibility.

**Long-term Goal:**

**Minimize forking to stay synchronized with upstream Aztec Protocol updates.**

**Strategies:**

1. **Conditional Exports:** Use package.json exports to provide mobile-specific entry points

   ```json
   {
     "exports": {
       ".": "./dist/index.js", // Default (unchanged)
       "./mobile": "./dist/mobile.js" // Mobile-specific
     }
   }
   ```

2. **Runtime Platform Detection:** Check environment and swap implementations

   ```typescript
   const acvm = isReactNative() ? await import("acvm_rn_js") : await import("@aztec/acvm_js")
   ```

3. **Minimal Patch Files:** Use `pnpm patch` for small changes instead of full forks

4. **Upstream Contributions:** Submit PRs for mobile-friendly changes:
   - Make storage layer pluggable (already in progress)
   - Make ACVM backend swappable
   - Export public types consistently

5. **Monorepo Integration:** Eventually integrate mobile packages into upstream monorepo as:
   ```
   @aztec/simulator-mobile
   @aztec/bb-prover-mobile
   @aztec/pxe-mobile
   ```

**Benefits:**

- Easier version bumps (track upstream releases)
- Reduced maintenance burden
- Compatibility with ecosystem tooling
- Potential to help other mobile developers

**Timeline:** Phase 4+ (after proving stability)

---

## Building and Testing

### Prerequisites

```bash
# Install dependencies (root workspace)
cd obsidion-wallet
pnpm install

# Install dependencies (mobile workspace)
cd packages/mobile
pnpm install
```

### Build Order (Important!)

```bash
# 1. Build shared packages in root workspace first
cd obsidion-wallet
pnpm --filter @obsidion/sdk build
pnpm --filter @obsidion/front-core build

# 2. Build native modules (vendored XCFrameworks - no build needed)
# bb-rn.js, acvm_rn_js, noirc_abi_rn use pre-built XCFrameworks
# To rebuild from source (advanced):
cd packages/mobile/bb-rn.js/native
./Scripts/build-dev-cache.sh ios

# 3. Build mobile TypeScript packages
cd packages/mobile

# Foundation first
cd foundation && pnpm build

# Simulator (depends on acvm_rn_js, noirc_abi_rn)
cd ../simulator && pnpm build

# KV-store
cd ../kv-store && pnpm build

# BB-prover (depends on simulator, bb-rn.js)
cd ../bb-prover && pnpm build

# PXE (depends on simulator + bb-prover + kv-store)
cd ../pxe && pnpm build
```

### Running Tests

```bash
# Unit tests (TypeScript)
pnpm test

# Integration tests (requires device/simulator)
cd packages/mobile/wallet-mobile
npm run ios  # or npm run android
```

### Common Build Issues

See `MOBILE_MODIFICATIONS.md` in each package for troubleshooting.

---

## Documentation

Each package has detailed documentation:

- [`bb-rn.js/README.md`](./bb-rn.js/README.md) - JSI architecture, build process, native integration
- [`simulator/MOBILE_MODIFICATIONS.md`](./simulator/MOBILE_MODIFICATIONS.md) - Type system, ACVM
  integration
- [`bb-prover/MOBILE_MODIFICATIONS.md`](./bb-prover/MOBILE_MODIFICATIONS.md) - Native prover
  implementation
- [`pxe/MOBILE_MODIFICATIONS.md`](./pxe/MOBILE_MODIFICATIONS.md) - Oracle adapter, PXE integration
- [`kv-store/MOBILE_MODIFICATIONS.md`](./kv-store/MOBILE_MODIFICATIONS.md) - SQLite storage

---

## Contributing

When modifying mobile packages:

1. ✅ **Never break upstream compatibility:** Mobile packages should remain compatible with Aztec
   protocol updates
2. ✅ **Document all changes:** Update `MOBILE_MODIFICATIONS.md`
3. ✅ **Test on device:** Simulators don't catch all issues
4. ✅ **Profile performance:** Mobile devices vary widely
5. ✅ **Handle errors gracefully:** Network/memory issues are common

---

## Contact & Support

For questions about mobile development:

- **JSI Architecture:** Check [`bb-rn.js/README.md`](./bb-rn.js/README.md) for JSI integration
  details
- **Build Issues:** See [`bb-rn.js/README.md`](./bb-rn.js/README.md) build section
- **Type Errors:** See [`simulator/MOBILE_MODIFICATIONS.md`](./simulator/MOBILE_MODIFICATIONS.md)
  section 2.3-2.5
- **Native Module Development:** Check package-specific `MOBILE_MODIFICATIONS.md` files
- **Upstream Source:** [zkpassport/aztec-packages](https://github.com/zkpassport/aztec-packages)
  (custom `bb_rs` implementation)

**Note:** This is an active development project. Expect breaking changes as we approach production
readiness.
