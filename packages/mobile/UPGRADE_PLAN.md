# Mobile Aztec Version Bump: 3.0.0-devnet.2 → 3.0.0-devnet.20251212

## Executive Summary

Based on diff analysis between `3.0.0-devnet.2` and `pr/obsidion-mobile-devnet` branches:

- **Breaking proof rename**: `ClientIvcProof` → `ChonkProof` ("Client Honk")
- **Foundation restructuring**: `@aztec/foundation/fields` → `@aztec/foundation/curves/bn254`
- **New injectable simulator**: PXE now accepts `simulator` option → simulator becomes standalone
- **KV-store interfaces now exported**: Can import from `@aztec/kv-store/interfaces` directly

**Additional considerations:**

- **Xcode 26.2 upgrade**: Requires React Native upgrade for compatibility
- **Storage evaluation**: Opportunity to evaluate alternatives to op-sqlite
- **bb-rn.js Nitro migration**: Already completed (see `aztec/bb-rn.js/UPGRADE_AND_NITRO_PLAN.md`)

---

## Related Documentation

- **bb-rn.js upgrade plan**: `aztec/bb-rn.js/UPGRADE_AND_NITRO_PLAN.md` — Nitro migration complete
  ✅
- **Foundation fork docs**: `docs/FOUNDATION.md` — Why crypto/fields forks are needed
- **bb-rn.js docs**: `docs/BBJS.md` — Why bb.js fork exists

---

## Upgrade Order (Dependency-Aware)

```mermaid
flowchart TD
    subgraph phase0 [Phase 0: Native - DONE]
        BBRN[bb-rn.js + Nitro ✅]
    end

    subgraph phase1 [Phase 1: Standalone Packages]
        Store[aztec-sqlite-store]
        Prover[aztec-react-native-prover]
    end

    subgraph phase2 [Phase 2: Forks]
        Foundation[foundation]
        Simulator[simulator]
        PXE[pxe]
    end

    subgraph phase3 [Phase 3: App Integration]
        WalletMobile[wallet-mobile configs]
        Scripts[scripts/]
    end

    BBRN --> Foundation
    Store --> Foundation
    Prover --> Foundation
    Foundation --> Simulator
    Foundation --> PXE
    Simulator --> PXE
    PXE --> WalletMobile
```

---

## Phase 1: Standalone Packages

### 1.1 aztec-sqlite-store

**Impact**: LOW - Refactor to use upstream interfaces

**Changes Required**:

1. **Delete the `interfaces/` folder** - no longer needed since `@aztec/kv-store` now exports
   interfaces:

```bash
rm -rf packages/mobile/obsidion/aztec-sqlite-store/src/interfaces/
```

2. **Update imports** to use upstream interfaces:

```typescript
// Before (copy-pasted interfaces)
import type { AztecAsyncMap } from "./interfaces/map.js"
import type { AztecAsyncMultiMap } from "./interfaces/multi_map.js"
import type { AztecAsyncKVStore } from "./interfaces/store.js"

// After (from upstream)
import type {
  AztecAsyncMap,
  AztecAsyncMultiMap,
  AztecAsyncKVStore,
  AztecAsyncSet,
  AztecAsyncArray,
  AztecAsyncSingleton,
} from "@aztec/kv-store/interfaces"
```

3. **Add new interface method** `getValueCountAsync()` to `OPSqliteAztecMultiMap`:

```typescript
async getValueCountAsync(key: K): Promise<number> {
  const serializedKey = this.serializeKey(key);
  const result = await this.db.executeAsync(
    `SELECT COUNT(*) as count FROM data WHERE container = ? AND key = ?`,
    [this.name, serializedKey]
  );
  return result.rows?.item(0)?.count ?? 0;
}
```

**Validation**: `pnpm --filter @obsidion/aztec-sqlite-store build`

---

### 1.2 aztec-react-native-simulator (NEW STANDALONE PACKAGE)

**Impact**: MEDIUM - Move from fork to standalone package

**Rationale**: The simulator fork contains mobile-specific ACVM implementation. Moving to
standalone:

1. Clarifies what's mobile-specific vs. upstream
2. Reduces fork maintenance burden
3. Follows the pattern of other mobile packages (prover, store)

**See Section 2.3** for detailed implementation steps.

---

### 1.3 aztec-react-native-prover

**Impact**: HIGH - Interface rename + conversion changes

**Required Changes**:

1. **Rename proof method and type** in `src/bb-react-native-prover.ts`:

```typescript
// Before
import { ClientIvcProofWithPublicInputs } from "@aztec/stdlib/proofs/client_ivc_proof"

export class BBRNPrivateKernelProver implements PrivateKernelProver {
  async createClientIvcProof(
    executionSteps: PrivateExecutionStep[],
  ): Promise<ClientIvcProofWithPublicInputs> {
    // ...
  }
}

// After
import { ChonkProofWithPublicInputs } from "@aztec/stdlib/proofs/chonk_proof"

export class BBRNPrivateKernelProver implements PrivateKernelProver {
  async createChonkProof(
    executionSteps: PrivateExecutionStep[],
  ): Promise<ChonkProofWithPublicInputs> {
    // ...
  }
}
```

2. **Update bb_rs API call** (verify actual method name in bb_rs):

```typescript
// Check if bb_rs renamed the method - likely one of:
await this.api.acirProveChonk(...)
// or
await this.api.acirProveAztecClient(...)  // might stay same
```

3. **Update conversion imports** in `src/noir-protocol-circuits-types/conversion/client.ts`:

```typescript
// Before
import { Fr } from "@aztec/foundation/fields"

// After
import { Fr } from "@aztec/foundation/curves/bn254"
```

4. **Update conversion functions** - apply upstream changes:

| Change                                                | Action                                               |
| ----------------------------------------------------- | ---------------------------------------------------- |
| Remove `mapOptionalNumberFromNoir`                    | Delete function                                      |
| Remove `mapOptionalNumberToNoir`                      | Delete function                                      |
| Remove `split_counter`                                | Remove from `mapPrivateValidationRequestsToNoir`     |
| `mapReadRequestToNoir` → `mapScopedReadRequestToNoir` | Update calls                                         |
| Add `expected_non_revertible_side_effect_counter`     | Add to mapping                                       |
| Add `expected_revertible_side_effect_counter`         | Add to mapping                                       |
| Add `claimed_revertible_counter`                      | Add to `mapPrivateKernelCircuitPublicInputsFromNoir` |
| Remove `min_revertible_side_effect_counter`           | Remove from reset hints                              |

**Validation**: `pnpm --filter @obsidion/aztec-react-native-prover build`

---

## Phase 2: Forks

### 2.1 foundation

**Impact**: MEDIUM - Restructure to match upstream paths with async implementations

**Key Insight**: Upstream moved `fields/` → `curves/bn254/`. We should follow the same structure but
with our async JSI implementations that call bb-rn.js instead of sync WASM.

**Current state**:

- `src/fields/` — Contains `Fr`, `Fq`, `Point`, `Coordinate`, BLS12 types (uses
  `BarretenbergNative`)
- `src/crypto/*` — Uses `BarretenbergApiNative` (async JSI)
- `src/proving-progress/` — Our custom mobile addition (keep as-is)

**Target state**:

- `src/curves/bn254/` — `Fr`, `Fq`, `Bn254G1Point`, `Bn254G2Point` (async, calls bb-rn.js)
- `src/curves/grumpkin/` — Grumpkin `Point`, `Scalar` (async, calls bb-rn.js)
- `src/curves/bls12/` — BLS12 fields/points (async, calls bb-rn.js)
- `src/crypto/*` — Keep our async implementations
- `src/proving-progress/` — Keep our custom addition

#### Step 1: Create `curves/` folder structure

```bash
cd packages/mobile/aztec/foundation/src
mkdir -p curves/bn254 curves/grumpkin curves/bls12
```

#### Step 2: Move and refactor field types to `curves/bn254/`

Create `curves/bn254/field.ts` based on our `fields/fields.ts` but matching upstream API:

```typescript
// src/curves/bn254/field.ts
import { BarretenbergNative } from "@aztec/bb.js"
// ... existing Fr/Fq implementation using BarretenbergNative (async)

export class Fr extends BaseField {
  // ...existing code...

  /**
   * Computes a square root using bb-rn.js (async JSI).
   */
  async sqrt(): Promise<Fr | null> {
    const api = await BarretenbergNative.getSingleton()
    const response = await api.bn254FrSqrt(this.toBuffer())
    // ... handle response
  }
}

export class Fq extends BaseField {
  // ...existing code with async sqrt using bb-rn.js...
}
```

Create `curves/bn254/point.ts` for G1/G2 points:

```typescript
// src/curves/bn254/point.ts
import { BarretenbergNative } from "@aztec/bb.js"
import { Fq, Fr } from "./field.js"

export class Bn254G1Point {
  constructor(
    public readonly x: Fq,
    public readonly y: Fq,
  ) {}

  async isOnCurve(): Promise<boolean> {
    const api = await BarretenbergNative.getSingleton()
    return await api.eccBn254G1IsOnCurve(/* point bytes */)
  }

  static async generator(scalar?: Fr): Promise<Bn254G1Point> {
    // Use bb-rn.js eccBn254G1Mul if scalar provided
  }
}

export class Bn254G2Point {
  // Similar async implementation using bb-rn.js
}
```

#### Step 3: Move Grumpkin types to `curves/grumpkin/`

```bash
# Move Point from fields/ to curves/grumpkin/
# Update to use async bb-rn.js calls (eccGrumpkinMul, eccGrumpkinAdd, etc.)
```

#### Step 4: Move BLS12 types to `curves/bls12/`

```bash
# Move bls12_fields.ts, bls12_point.ts from fields/ to curves/bls12/
```

#### Step 5: Update `curves/bn254/index.ts`

```typescript
// src/curves/bn254/index.ts
export * from "./field.js"
export * from "./point.js"
```

#### Step 6: Delete old `fields/` folder

```bash
rm -rf src/fields/
```

#### Step 7: Update package.json exports

```json
{
  "exports": {
    // ... existing exports ...
    // NEW: curves exports (matches upstream)
    "./curves/bn254": "./dest/curves/bn254/index.js",
    "./curves/grumpkin": "./dest/curves/grumpkin/index.js",
    "./curves/bls12": "./dest/curves/bls12/index.js",
    // NEW: crypto subpath exports
    "./crypto/aes128": "./dest/crypto/aes128/index.js",
    "./crypto/ecdsa": "./dest/crypto/ecdsa/index.js",
    "./crypto/grumpkin": "./dest/crypto/grumpkin/index.js",
    "./crypto/keccak": "./dest/crypto/keccak/index.js",
    "./crypto/keys": "./dest/crypto/keys/index.js",
    "./crypto/pedersen": "./dest/crypto/pedersen/index.js",
    "./crypto/poseidon": "./dest/crypto/poseidon/index.js",
    "./crypto/random": "./dest/crypto/random/index.js",
    "./crypto/schnorr": "./dest/crypto/schnorr/index.js",
    "./crypto/secp256k1": "./dest/crypto/secp256k1/index.js",
    "./crypto/secp256k1-signer": "./dest/crypto/secp256k1-signer/index.js",
    "./crypto/sha256": "./dest/crypto/sha256/index.js",
    "./crypto/sha512": "./dest/crypto/sha512/index.js",
    "./crypto/signature": "./dest/crypto/signature/index.js",
    // KEEP: our custom export
    "./proving-progress": "./dest/proving-progress/index.js"
    // REMOVED: "./fields" (moved to curves/bn254)
  }
}
```

#### Step 8: Update internal imports in `crypto/*`

```typescript
// Before (in crypto files)
import { Fr } from "../fields/index.js"

// After
import { Fr } from "../curves/bn254/index.js"
```

#### Step 9: Copy unchanged folders from upstream

```bash
SAFE_FOLDERS=(
  "array" "async-map" "async-pool" "bigint" "bigint-buffer" "buffer"
  "collection" "committable" "config" "decorators" "error" "eth-address"
  "eth-signature" "fs" "iterable" "json-rpc" "mutex" "noir" "number"
  "profiler" "promise" "queue" "retry" "running-promise" "schemas"
  "serialize" "sleep" "string" "timer" "transport" "trees" "types"
  "url" "validation" "message"
)

for folder in "${SAFE_FOLDERS[@]}"; do
  rsync -av --delete /path/to/aztec-packages/yarn-project/foundation/src/$folder/ ./$folder/
done
```

#### What we're keeping (mobile-specific)

- ✅ `crypto/*` — Our async implementations using `BarretenbergApiNative`
- ✅ `log/` — `SimpleLogger` instead of Pino
- ✅ `testing/` — Stubbed for RN compatibility
- ✅ `proving-progress/` — Our custom mobile addition

#### What we're NOT doing

- ❌ Adding `crypto/sync/` (that's the WASM sync version)
- ❌ Adding `crypto/bls/` (BLS keystore not needed on mobile)
- ❌ Adding `branded-types/` (not needed for mobile)

**Validation**: `pnpm --filter @aztec/foundation build`

---

### 2.2 pxe (KEEP FORK)

**Impact**: LOW - Keep fork for future modifications

**Note**: While upstream now supports simulator injection via `PXECreationOptions`, we're keeping
the fork for planned future modifications. The injection API is still useful and we should update
our fork to leverage it.

**Current State**:

- Fork already at `3.0.0-devnet.20251212` dependency versions
- Uses `workspace:*` for foundation
- ⚠️ Uses `workspace:*` for simulator — **will need update after simulator moves to standalone pkg**

**About `/storage` and `/testing` exports**: These are NOT used anywhere in mobile codebase
(verified via grep). They were likely copy-pasted from an older upstream version. **Remove them** to
match upstream.

**Required Changes**:

#### Step 1: Update simulator import

After simulator moves to standalone package:

```typescript
// Before (in entrypoints/client/bundle/utils.ts and lazy/utils.ts)
import { ACVMRNSimulator } from "@aztec/simulator/client"

// After
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
```

#### Step 2: Update package.json

```json
{
  "dependencies": {
    // Change simulator from workspace to standalone package
    "@obsidion/aztec-react-native-simulator": "workspace:*"
    // REMOVE: "@aztec/simulator": "workspace:*"
  },
  "exports": {
    "./server": "./dest/entrypoints/server/index.js",
    "./client/lazy": "./dest/entrypoints/client/lazy/index.js",
    "./client/bundle": "./dest/entrypoints/client/bundle/index.js",
    "./simulator": "./dest/contract_function_simulator/index.js",
    "./config": "./dest/config/index.js"
    // REMOVE: ./storage (not used)
    // REMOVE: ./testing (not used)
  }
}
```

#### Step 3: Sync unchanged files from upstream

```bash
cd packages/mobile/aztec/pxe/src

rsync -av --delete /path/to/aztec-packages/yarn-project/pxe/src/bin/ ./bin/
rsync -av --delete /path/to/aztec-packages/yarn-project/pxe/src/config/ ./config/
rsync -av --delete /path/to/aztec-packages/yarn-project/pxe/src/storage/ ./storage/
rsync -av --delete /path/to/aztec-packages/yarn-project/pxe/src/synchronizer/ ./synchronizer/
rsync -av --delete /path/to/aztec-packages/yarn-project/pxe/src/tagging/ ./tagging/
rsync -av --delete /path/to/aztec-packages/yarn-project/pxe/src/utils/ ./utils/
```

#### Step 4: Review and sync other folders

```bash
# These may have changes — review diffs first
diff -r /path/to/aztec-packages/yarn-project/pxe/src/contract_function_simulator/ \
        packages/mobile/aztec/pxe/src/contract_function_simulator/

diff -r /path/to/aztec-packages/yarn-project/pxe/src/private_kernel/ \
        packages/mobile/aztec/pxe/src/private_kernel/
```

**Validation**: `pnpm --filter @aztec/pxe build`

---

### 2.3 aztec-react-native-simulator (NEW STANDALONE PACKAGE)

**Impact**: MEDIUM - Move from fork to standalone package

**Rationale**: The simulator fork contains mobile-specific ACVM implementation (`acvm_rn.ts`).
Moving to a standalone package:

1. Clarifies what's mobile-specific vs. what's upstream
2. Reduces fork maintenance burden
3. Follows the pattern of other mobile packages (prover, store)

**Current Location**: `packages/mobile/aztec/simulator/` **New Location**:
`packages/mobile/obsidion/aztec-react-native-simulator/` **New Name**:
`@obsidion/aztec-react-native-simulator`

#### Step 1: Create new package structure

```
packages/mobile/obsidion/aztec-react-native-simulator/
├── package.json
├── tsconfig.json
└── src/
    ├── index.ts
    ├── acvm_rn.ts           # Copied from simulator/src/private/acvm_rn.ts
    └── circuit_simulator.ts  # Interface (from upstream)
```

#### Step 2: Create package.json

```json
{
  "name": "@obsidion/aztec-react-native-simulator",
  "version": "0.1.0",
  "type": "module",
  "main": "./dest/index.js",
  "exports": {
    ".": "./dest/index.js"
  },
  "scripts": {
    "build": "tsc -b",
    "clean": "rm -rf ./dest"
  },
  "dependencies": {
    "@aztec/foundation": "workspace:*",
    "@aztec/noir-acvm_js": "workspace:*",
    "@aztec/noir-noirc_abi": "workspace:*",
    "@aztec/stdlib": "3.0.0-devnet.20251212"
  },
  "devDependencies": {
    "typescript": "^5.3.3"
  }
}
```

#### Step 3: Create src/index.ts

```typescript
export { ACVMRNSimulator } from "./acvm_rn.js"
export type { CircuitSimulator } from "./circuit_simulator.js"
```

#### Step 4: Copy and update acvm_rn.ts

```typescript
// src/acvm_rn.ts
import { Fr } from "@aztec/foundation/curves/bn254" // Updated import path
import {
  beginExecuteUserCircuit,
  executeProtocolCircuit,
  resumeExecuteUserCircuit,
  type ForeignCallHandler,
  type ForeignCallOutput,
} from "@aztec/noir-acvm_js"
import type { CircuitSimulator } from "./circuit_simulator.js"

export class ACVMRNSimulator implements CircuitSimulator {
  // ... existing implementation from simulator/src/private/acvm_rn.ts
}
```

#### Step 5: Update pnpm-workspace.yaml

```yaml
packages:
  - aztec/foundation
  - aztec/bb-rn.js
  # REMOVE: - aztec/simulator
  - aztec/pxe
  - noir/acvm_rn_js
  - noir/noirc_abi_rn
  - obsidion/front-core-mobile
  - obsidion/aztec-contracts-mobile
  - obsidion/aztec-react-native-prover
  - obsidion/aztec-react-native-simulator # NEW
  - obsidion/aztec-sqlite-store
  - obsidion/react-native-keys
  - wallet-mobile
```

#### Step 6: Update root package.json overrides

```json
{
  "pnpm": {
    "overrides": {
      "@aztec/foundation": "workspace:*",
      "@aztec/pxe": "workspace:*",
      // REMOVE: "@aztec/simulator": "workspace:*"
      "@aztec/noir-acvm_js": "workspace:*",
      "@aztec/noir-noirc_abi": "workspace:*",
      "@aztec/bb.js": "workspace:*",
      "@obsidion/front-core": "workspace:../obsidion/front-core-mobile",
      "@obsidion/sdk": "workspace:../obsidion/aztec-contracts-mobile"
    }
  }
}
```

#### Step 7: Update wallet-mobile/package.json

```json
{
  "dependencies": {
    // REMOVE: "@aztec/simulator": "workspace:*"
    "@obsidion/aztec-react-native-simulator": "workspace:*"
  }
}
```

#### Step 8: Update wallet-mobile/metro.config.js

```javascript
// Update workspacePackages list
const workspacePackages = [
  "@aztec/foundation",
  "@aztec/pxe",
  // REMOVE: "@aztec/simulator"
]

// Update watchFolders
config.watchFolders = [
  // ...existing folders...
  // REMOVE: path.resolve(__dirname, "../aztec/simulator"),
  path.resolve(__dirname, "../obsidion/aztec-react-native-simulator"), // NEW
  // ...
]

// Update blockList
// REMOVE: "../aztec/simulator" from blockList patterns
```

#### Step 9: Delete old simulator fork

```bash
rm -rf packages/mobile/aztec/simulator/
```

**Validation**: `pnpm --filter @obsidion/aztec-react-native-simulator build`

---

## Phase 3: App Integration (wallet-mobile & scripts)

### 3.1 wallet-mobile/package.json

Update Aztec dependency versions:

```json
{
  "dependencies": {
    "@aztec/aztec.js": "3.0.0-devnet.20251212",
    "@aztec/stdlib": "3.0.0-devnet.20251212"
    // workspace:* deps don't need version changes
  }
}
```

**No changes needed for**:

- `@aztec/foundation`: workspace:\*
- `@aztec/bb.js`: workspace:\*
- `@aztec/pxe`: workspace:\*
- `@aztec/simulator`: workspace:\*
- `@aztec/noir-acvm_js`: workspace:\*
- `@aztec/noir-noirc_abi`: workspace:\*

### 3.2 wallet-mobile/metro.config.js

**Current config is already correct** for the fork structure. No changes needed unless:

1. Upstream adds new subpath exports we need to resolve
2. New mocks are needed for added Node.js modules

Verify these resolvers still work:

```javascript
// These should still resolve correctly:
const workspacePackages = ["@aztec/foundation", "@aztec/pxe", "@aztec/simulator"]
```

If upstream added new foundation subpaths (like `./curves/bn254`), add alias:

```javascript
config.resolver.alias = {
  // ... existing aliases ...
  // Add if needed for compatibility:
  "@aztec/foundation/curves/bn254": path.resolve(
    __dirname,
    "../aztec/foundation/dest/fields/index.js",
  ),
}
```

### 3.3 wallet-mobile/babel.config.js

**No changes expected**. Current config handles:

- `import.meta` transformation
- TypeScript compilation
- react-native-reanimated plugin

### 3.4 wallet-mobile/app.json

**No changes needed**. Expo config is app-level, not Aztec-dependent.

### 3.5 wallet-mobile/mocks/

Review if new mocks are needed:

| Mock File              | Purpose                        | Changes Needed |
| ---------------------- | ------------------------------ | -------------- |
| `fs-mock.js`           | Node fs/promises               | None expected  |
| `net-mock.js`          | Node net module                | None expected  |
| `crypto-mock.js`       | Node crypto                    | None expected  |
| `module-mock.js`       | Node module                    | None expected  |
| `node-util-mock.js`    | Node util                      | None expected  |
| `svelte-store-mock.js` | Svelte store (lmdb transitive) | None expected  |
| `util-types-mock.js`   | util/types                     | None expected  |
| `async_hooks-mocks.js` | async_hooks                    | None expected  |
| `child_process-empty`  | child_process                  | None expected  |

**If upstream added new Node.js deps**, add corresponding mocks.

### 3.6 wallet-mobile/ios/

#### Podfile

**May need updates if**:

- New native dependencies added
- react-native-nitro-modules needs special pod config

Current Podfile should work. After all TS builds complete:

```bash
cd wallet-mobile/ios
pod install --repo-update
```

#### Xcode project

After `pod install`:

1. Open `walletmobile.xcworkspace`
2. Verify BBRN.xcframework is linked
3. Verify Nitro modules are linked
4. Build and test

### 3.7 wallet-mobile/metroResolvers/index.js

**Current resolver is robust**. May need updates if:

1. New workspace packages added
2. New subpath exports need resolution

Current handles:

- `@obsidion/*` packages
- `@aztec/foundation/*` subpaths
- `@aztec/pxe/*` subpaths
- `@aztec/simulator/*` subpaths
- TypeScript ESM .js → .ts resolution
- pnpm store fallback

### 3.8 scripts/download-crs.sh

**No changes expected**. CRS download script is independent of Aztec version.

Verify CRS sizes haven't changed:

- BN254: 2^20 points (~67 MB)
- Grumpkin: 2^16+1 points (~4 MB)

If sizes changed, update the script and re-download.

### 3.9 Root package.json (packages/mobile/package.json)

Verify pnpm.overrides are complete:

```json
{
  "pnpm": {
    "overrides": {
      "@aztec/foundation": "workspace:*",
      "@aztec/pxe": "workspace:*",
      "@aztec/simulator": "workspace:*",
      "@aztec/noir-acvm_js": "workspace:*",
      "@aztec/noir-noirc_abi": "workspace:*",
      "@aztec/bb.js": "workspace:*",
      "@obsidion/front-core": "workspace:../obsidion/front-core-mobile",
      "@obsidion/sdk": "workspace:../obsidion/aztec-contracts-mobile"
    }
  }
}
```

---

## Phase 4: Integration Testing (DEFERRED)

> **Note**: Testing deferred until all packages build successfully.

### 4.1 Build all packages

```bash
cd packages/mobile
pnpm build
```

### 4.2 TypeScript validation

```bash
pnpm tsc --noEmit
```

### 4.3 iOS build

```bash
cd wallet-mobile/ios
pod install
cd ..
npx expo run:ios
```

### 4.4 Functional test

Test the proving flow end-to-end on device/simulator.

---

## Key API Changes Reference

| Before                           | After                                                 |
| -------------------------------- | ----------------------------------------------------- |
| `@aztec/foundation/fields`       | `@aztec/foundation/curves/bn254` (we match upstream!) |
| `@aztec/foundation/crypto`       | `@aztec/foundation/crypto/random` (subpath exports)   |
| `@aztec/simulator/client`        | `@obsidion/aztec-react-native-simulator` (standalone) |
| `ClientIvcProof`                 | `ChonkProof`                                          |
| `ClientIvcProofWithPublicInputs` | `ChonkProofWithPublicInputs`                          |
| `createClientIvcProof()`         | `createChonkProof()`                                  |
| `initSRSClientIVC()`             | `initSRSChonk()`                                      |
| Copy-pasted kv-store interfaces  | `@aztec/kv-store/interfaces`                          |
| Hand-written JSI (`BBRN.mm`)     | Nitro Modules + Nitrogen codegen (`HybridBBRN.mm`)    |
| `globalThis.__bbnative`          | `NitroModules.createHybridObject<BBRN>('BBRN')`       |
| `buffer.slice()` copies          | Direct `ArrayBuffer` access (zero-copy)               |

---

## Updated Package Structure

After upgrade, the mobile workspace will have:

```
packages/mobile/
├── aztec/                                # Forks (2 packages - reduced!)
│   ├── bb-rn.js/                         # @aztec/bb.js fork (Nitro JSI) ✅ UPGRADED
│   ├── foundation/                       # @aztec/foundation fork (async JSI)
│   │   └── src/curves/bn254/             # NEW: Fr, Fq, Points (async bb-rn.js)
│   └── pxe/                              # @aztec/pxe fork (kept for modifications)
│
├── noir/                                 # Noir native modules (unchanged)
│   ├── acvm_rn_js/                       # Native ACVM bindings
│   └── noirc_abi_rn/                     # Native ABI bindings
│
├── obsidion/                             # Standalone packages (injectable)
│   ├── aztec-react-native-prover/        # PrivateKernelProver impl
│   ├── aztec-react-native-simulator/     # CircuitSimulator impl (NEW - moved from fork!)
│   ├── aztec-sqlite-store/               # AztecAsyncKVStore impl
│   ├── front-core-mobile/                # front-core wrapper
│   ├── aztec-contracts-mobile/           # aztec-contracts wrapper
│   └── react-native-keys/                # Key management
│
├── scripts/                              # Build scripts
│   └── download-crs.sh                   # CRS download
│
├── docs/                                 # Documentation
│   ├── FOUNDATION.md                     # Why foundation fork needed
│   └── BBJS.md                           # Why bb.js fork needed
│
└── wallet-mobile/                        # React Native app
    ├── ios/                              # Xcode project + Pods
    ├── mocks/                            # Node.js module mocks
    ├── metroResolvers/                   # Custom Metro resolver
    └── src/                              # App source
```

**Architecture Benefits**:

- **bb-rn.js**: Nitro provides zero-copy ArrayBuffer access (40x faster than WASM)
- **foundation**: curves/bn254 matches upstream structure with async JSI implementations
- **pxe**: Fork allows future mobile-specific modifications
- **aztec-react-native-simulator**: Standalone package, cleaner separation of concerns
- **Standalone packages**: Injectable, testable, maintainable

---

## Risk Assessment

| Package                      | Risk   | Notes                                             |
| ---------------------------- | ------ | ------------------------------------------------- |
| bb-rn.js                     | ✅ Low | Already done - Nitro migration complete           |
| aztec-sqlite-store           | Low    | Interface update + one method                     |
| aztec-react-native-prover    | Medium | Interface + conversion changes (Chonk)            |
| aztec-react-native-simulator | Medium | New standalone package, move from fork            |
| foundation                   | Medium | Restructure fields → curves/bn254 with async impl |
| pxe                          | Low    | Update simulator import, remove unused exports    |
| wallet-mobile                | Low    | Config updates for simulator location change      |

---

---

## Phase 5: Xcode 26.2 & React Native Upgrade (OPTIONAL)

### 5.1 Why Upgrade React Native?

**Current versions:**

- React Native: `0.74.5`
- Expo SDK: `51`
- Xcode: `26.2` (just upgraded)

**Issue**: React Native 0.74.x has known compatibility issues with Xcode 26.x:

- Metal compiler errors with GPU libraries (Reanimated, Skia, Lottie)
- Swift module caching/linking errors
- Simulator performance degradation

**Recommendation**: Upgrade to React Native **0.81+** which has explicit Xcode 26 support.

### 5.2 React Native Upgrade Path

```mermaid
flowchart LR
    Current["RN 0.74.5\nExpo 51"] --> Target["RN 0.81+\nExpo 53+"]
    Target --> NewArch["New Architecture\nEnabled by default"]
```

**Steps:**

1. **Use React Native Upgrade Helper**:

   ```bash
   # Check diff: https://react-native-community.github.io/upgrade-helper/?from=0.74.5&to=0.81.0
   ```

2. **Update `package.json`**:

   ```json
   {
     "dependencies": {
       "react": "18.3.1",
       "react-native": "0.81.0",
       "expo": "~53.0.0"
     }
   }
   ```

3. **Enable precompiled builds** (optional, saves compile time):

   ```bash
   RCT_USE_RN_DEP=1 RCT_USE_PREBUILT_RNCORE=1 bundle exec pod install
   ```

4. **If precompiled builds fail** with Xcode 26, add to Xcode project:
   ```
   SWIFT_ENABLE_EXPLICIT_MODULES = NO
   ```

### 5.3 Key Library Updates

| Library                   | Current | Target  | Notes            |
| ------------------------- | ------- | ------- | ---------------- |
| react-native              | 0.74.5  | 0.81.x  | Xcode 26 support |
| expo                      | ~51.0.0 | ~53.0.0 | Match RN version |
| react-native-reanimated   | ~3.10.1 | ~3.16+  | Metal fixes      |
| @op-engineering/op-sqlite | ^10.1.0 | ^15.2.2 | Latest stable    |

---

## Phase 6: Storage Solution Evaluation (OPTIONAL)

### 6.1 Current Setup: op-sqlite

**Current**: `@op-engineering/op-sqlite@^10.1.0` **Latest**: `15.2.2` (released Jan 8, 2026)

**Pros of op-sqlite:**

- High performance JSI bindings
- Full SQLite feature set
- Good for complex queries (multi-map, ranges)
- Active maintenance

**Cons:**

- Heavier than simple KV stores
- More complex setup

### 6.2 Alternatives Evaluation

| Solution              | Type     | JSI       | Performance | Use Case                        |
| --------------------- | -------- | --------- | ----------- | ------------------------------- |
| **op-sqlite**         | SQL DB   | Yes       | Excellent   | Complex queries, large datasets |
| **react-native-mmkv** | KV Store | Yes       | Fastest     | Simple KV, small data           |
| **expo-sqlite**       | SQL DB   | Yes (new) | Good        | Expo-managed projects           |
| **WatermelonDB**      | ORM      | Yes       | Good        | Offline-first with sync         |

### 6.3 Analysis: Should We Switch?

**aztec-sqlite-store requirements:**

- Key-value map operations
- Multi-map (key → multiple values)
- Range queries (`entries()`, `keys()`)
- Binary data storage (witnesses, proofs)
- Transaction support

**Recommendation: Stick with op-sqlite**, but upgrade to latest version.

**Reasoning:**

1. **MMKV is faster but limited**: Great for simple KV, but doesn't support:
   - Range queries efficiently
   - Multi-map patterns
   - Complex indexing needed by PXE

2. **expo-sqlite**: Good option, but op-sqlite has better JSI performance benchmarks

3. **WatermelonDB**: Overkill, designed for sync scenarios

### 6.4 Recommended Storage Changes

```json
// package.json update
{
  "dependencies": {
    "@op-engineering/op-sqlite": "^15.2.2" // Upgrade from ^10.1.0
  }
}
```

**After upgrade, verify:**

- SQLite version compatibility
- Any API changes between v10 and v15
- Performance regression testing

### 6.5 Future Consideration: Hybrid Approach

For maximum performance, consider:

```typescript
// Use MMKV for hot data (session, preferences)
import { MMKV } from "react-native-mmkv"
const mmkv = new MMKV()

// Use op-sqlite for cold data (notes, nullifiers, sync state)
import { createStore } from "@obsidion/aztec-sqlite-store"
const pxeStore = await createStore("pxe_data", config)
```

This hybrid approach could improve UX for frequently accessed data while maintaining SQLite for the
heavy PXE storage needs. Consider this for a future optimization pass.

---

## Updated Checklist

### Phase 0: Native Layer (DONE ✅)

- [x] **bb-rn.js**: Nitro migration complete (see `aztec/bb-rn.js/UPGRADE_AND_NITRO_PLAN.md`)
- [x] **XCFramework**: Rebuilt with Xcode 26.x VLA fix
- [x] **Phase C methods**: BN254 G1/G2, Fq, Secp256r1 ECDSA exposed

### Phase 1: Standalone Packages

- [ ] **aztec-sqlite-store**: Remove interfaces/, use `@aztec/kv-store/interfaces`, add
      `getValueCountAsync()`
- [ ] **aztec-react-native-prover**: Rename `createClientIvcProof` → `createChonkProof`, update
      conversions
- [ ] **aztec-react-native-simulator**: Create new standalone package from simulator fork

### Phase 2: Forks

- [ ] **foundation**:
  - [ ] Create `curves/bn254/` with async Fr, Fq, Bn254G1Point, Bn254G2Point
  - [ ] Create `curves/grumpkin/` with async Point, Scalar
  - [ ] Create `curves/bls12/` with async BLS12 types
  - [ ] Delete old `fields/` folder
  - [ ] Update internal imports in `crypto/*`
  - [ ] Add new subpath exports to package.json
  - [ ] Keep `proving-progress/` export
- [ ] **pxe**:
  - [ ] Update simulator import to `@obsidion/aztec-react-native-simulator`
  - [ ] Remove `/storage` and `/testing` exports
  - [ ] Sync unchanged folders from upstream

### Phase 3: App Integration

- [ ] **pnpm-workspace.yaml**:
  - [ ] Remove `aztec/simulator`
  - [ ] Add `obsidion/aztec-react-native-simulator`
- [ ] **packages/mobile/package.json**:
  - [ ] Remove `@aztec/simulator` from overrides
- [ ] **wallet-mobile/package.json**:
  - [ ] Replace `@aztec/simulator` with `@obsidion/aztec-react-native-simulator`
- [ ] **wallet-mobile/metro.config.js**:
  - [ ] Remove `../aztec/simulator` from watchFolders
  - [ ] Add `../obsidion/aztec-react-native-simulator` to watchFolders
  - [ ] Update blockList patterns
- [ ] **wallet-mobile/ios**: Run `pod install --repo-update`

### Phase 4: Testing (DEFERRED)

- [ ] **Build all packages**: `pnpm build`
- [ ] **TypeScript check**: `pnpm tsc --noEmit`
- [ ] **iOS build**: `pod install && npx expo run:ios`
- [ ] **Functional test**: End-to-end proving flow on device

### Optional: Xcode 26.2 Compatibility

- [ ] **Upgrade React Native**: 0.74.5 → 0.81.x
- [ ] **Upgrade Expo SDK**: 51 → 53
- [ ] **Update native dependencies**: Reanimated, etc.
- [ ] **Test Metal shader compilation**: Verify GPU libraries work

### Optional: Storage Updates

- [ ] **Upgrade op-sqlite**: 10.1.0 → 15.2.2
- [ ] **Verify API compatibility**: Check for breaking changes
- [ ] **Performance test**: Benchmark after upgrade

---

## Estimated Timeline

| Phase     | Task                                               | Time            | Status     |
| --------- | -------------------------------------------------- | --------------- | ---------- |
| 0         | bb-rn.js Nitro migration                           | 4-6 hours       | ✅ DONE    |
| 1         | Standalone packages (store, prover, **simulator**) | 2-3 hours       | ⏳ Pending |
| 2         | Forks (foundation curves/, pxe)                    | 2-3 hours       | ⏳ Pending |
| 3         | App integration (configs, metro)                   | 1 hour          | ⏳ Pending |
| 4         | Testing (deferred)                                 | 1-2 hours       | ⏳ Pending |
| 5         | React Native upgrade (optional)                    | 2-4 hours       | Optional   |
| 6         | Storage upgrade (optional)                         | 1 hour          | Optional   |
| **Total** |                                                    | **10-16 hours** |            |
