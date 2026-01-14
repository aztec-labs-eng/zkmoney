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

---

## Upgrade Order (Dependency-Aware)

```mermaid
flowchart TD
    subgraph phase1 [Phase 1: Standalone Packages]
        Store[aztec-sqlite-store]
        Simulator[aztec-react-native-simulator NEW]
        Prover[aztec-react-native-prover]
    end
    
    subgraph phase2 [Phase 2: Forks]
        Foundation[foundation]
        PXE[pxe - may remove fork]
    end
    
    Store --> Foundation
    Simulator --> Foundation
    Prover --> Foundation
    Foundation --> PXE
```

---

## Phase 1: Standalone Packages

### 1.1 aztec-sqlite-store

**Impact**: LOW - Refactor to use upstream interfaces

**Changes Required**:

1. **Delete the `interfaces/` folder** - no longer needed since `@aztec/kv-store` now exports interfaces:

```bash
rm -rf packages/mobile/obsidion/aztec-sqlite-store/src/interfaces/
```

2. **Update imports** to use upstream interfaces:

```typescript
// Before (copy-pasted interfaces)
import type { AztecAsyncMap } from './interfaces/map.js';
import type { AztecAsyncMultiMap } from './interfaces/multi_map.js';
import type { AztecAsyncKVStore } from './interfaces/store.js';

// After (from upstream)
import type {
  AztecAsyncMap,
  AztecAsyncMultiMap,
  AztecAsyncKVStore,
  AztecAsyncSet,
  AztecAsyncArray,
  AztecAsyncSingleton,
} from '@aztec/kv-store/interfaces';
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

**Impact**: NEW - Extract from simulator fork to standalone package

**Rationale**: PXE now accepts `simulator` option via `PXECreationOptions`, making the simulator fork unnecessary.

**Create new package** at `packages/mobile/obsidion/aztec-react-native-simulator/`:

```
aztec-react-native-simulator/
├── package.json
├── tsconfig.json
└── src/
    ├── index.ts
    └── acvm-rn-simulator.ts
```

**package.json**:

```json
{
  "name": "@obsidion/aztec-react-native-simulator",
  "version": "0.1.0",
  "type": "module",
  "main": "./dest/index.js",
  "exports": {
    ".": "./dest/index.js"
  },
  "dependencies": {
    "@aztec/foundation": "workspace:*",
    "@aztec/noir-acvm_js": "workspace:*",
    "@aztec/simulator": "workspace:*",
    "@aztec/stdlib": "workspace:*"
  }
}
```

**src/index.ts**:

```typescript
export { ACVMRNSimulator } from './acvm-rn-simulator.js';
```

**src/acvm-rn-simulator.ts** - Copy from current fork with updated imports:

```typescript
import type { FunctionArtifactWithContractName } from '@aztec/stdlib/abi';
import type { NoirCompiledCircuitWithName } from '@aztec/stdlib/noir';
import { Fr } from '@aztec/foundation/curves/bn254';  // UPDATED PATH
import {
  type ForeignCallHandler,
  beginExecuteUserCircuit,
  executeProtocolCircuit,
  resumeExecuteUserCircuit,
  type ForeignCallOutput,
} from '@aztec/noir-acvm_js';
import type {
  ACIRCallback,
  ACIRExecutionResult,
  ACVMWitness,
  CircuitSimulator,
} from '@aztec/simulator/client';  // ALL FROM UPSTREAM NOW

export class ACVMRNSimulator implements CircuitSimulator {
  // ... existing implementation unchanged
}
```

**Delete old fork**: After creating standalone package, delete:
- `packages/mobile/aztec/simulator/` (entire folder)

**Validation**: `pnpm --filter @obsidion/aztec-react-native-simulator build`

---

### 1.3 aztec-react-native-prover

**Impact**: HIGH - Interface rename + conversion changes

**Required Changes**:

1. **Rename proof method and type** in `src/bb-react-native-prover.ts`:

```typescript
// Before
import { ClientIvcProofWithPublicInputs } from '@aztec/stdlib/proofs/client_ivc_proof';

export class BBRNPrivateKernelProver implements PrivateKernelProver {
  async createClientIvcProof(executionSteps: PrivateExecutionStep[]): Promise<ClientIvcProofWithPublicInputs> {
    // ...
  }
}

// After
import { ChonkProofWithPublicInputs } from '@aztec/stdlib/proofs/chonk_proof';

export class BBRNPrivateKernelProver implements PrivateKernelProver {
  async createChonkProof(executionSteps: PrivateExecutionStep[]): Promise<ChonkProofWithPublicInputs> {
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
import { Fr } from '@aztec/foundation/fields';

// After
import { Fr } from '@aztec/foundation/curves/bn254';
```

4. **Update conversion functions** - apply upstream changes:

| Change | Action |
|--------|--------|
| Remove `mapOptionalNumberFromNoir` | Delete function |
| Remove `mapOptionalNumberToNoir` | Delete function |
| Remove `split_counter` | Remove from `mapPrivateValidationRequestsToNoir` |
| `mapReadRequestToNoir` → `mapScopedReadRequestToNoir` | Update calls |
| Add `expected_non_revertible_side_effect_counter` | Add to mapping |
| Add `expected_revertible_side_effect_counter` | Add to mapping |
| Add `claimed_revertible_counter` | Add to `mapPrivateKernelCircuitPublicInputsFromNoir` |
| Remove `min_revertible_side_effect_counter` | Remove from reset hints |

**Validation**: `pnpm --filter @obsidion/aztec-react-native-prover build`

---

## Phase 2: Forks

### 2.1 foundation

**Impact**: HIGH - Major restructuring

**Strategy**: Selective copy + merge

**Step 1**: Copy unmodified folders fresh from upstream:

```bash
cd packages/mobile/aztec/foundation/src

# Copy all folders EXCEPT crypto, log, testing (fields is deleted upstream)
rsync -av --exclude='crypto' --exclude='log' --exclude='testing' \
  /path/to/aztec-packages/yarn-project/foundation/src/ ./

# Note: fields/ is DELETED upstream - moved to curves/
```

**Step 2**: Create new `curves/` directory structure:

```bash
mkdir -p curves/bn254
mkdir -p curves/grumpkin
mkdir -p curves/bls12
```

Copy upstream curves files, then update your `bn254/field.ts` if you have custom modifications for the `sqrt()` function.

**Step 3**: Update imports in your modified `crypto/*` files:

```typescript
// All crypto files that import Fr/Point:
// Before
import { Fr } from '../fields/index.js';

// After
import { Fr } from '../curves/bn254/index.js';
```

**Step 4**: Delete removed files:

```bash
rm src/index.ts  # Root CommonJS reexport removed
rm -rf src/fields/  # Moved to curves/
```

**Validation**: `pnpm --filter @aztec/foundation build`

---

### 2.2 pxe

**Impact**: MINIMAL - May not need fork anymore

**Good News**: The PXE fork may be **unnecessary** now. Upstream added simulator injection:

```typescript
// yarn-project/pxe/src/entrypoints/pxe_creation_options.ts
export type PXECreationOptions = {
  loggers?: PXELoggers;
  useLogSuffix?: boolean | string;
  prover?: PrivateKernelProver;
  store?: AztecAsyncKVStore;
  simulator?: CircuitSimulator;  // NEW!
};
```

**Recommended**: Remove the fork entirely. Just inject your simulator at runtime:

```typescript
import { createPXE } from '@aztec/pxe/client/bundle';
import { ACVMRNSimulator } from '@obsidion/aztec-react-native-simulator';
import { BBRNPrivateKernelProver } from '@obsidion/aztec-react-native-prover';
import { createStore } from '@obsidion/aztec-sqlite-store';

const simulator = new ACVMRNSimulator();
const prover = new BBRNPrivateKernelProver(simulator);
const store = await createStore('pxe_data', config, logger);

const pxe = await createPXE(node, config, {
  prover,
  store,
  simulator,  // Now injectable!
});
```

**Delete old fork**:

```bash
rm -rf packages/mobile/aztec/pxe/
```

**Update pnpm.overrides** in `packages/mobile/package.json` - remove PXE override:

```json
{
  "pnpm": {
    "overrides": {
      "@aztec/foundation": "workspace:*",
      "@aztec/bb.js": "workspace:*",
      "@aztec/noir-acvm_js": "workspace:*",
      "@aztec/noir-noirc_abi": "workspace:*"
      // REMOVED: "@aztec/pxe": "workspace:*"
      // REMOVED: "@aztec/simulator": "workspace:*"
    }
  }
}
```

**Validation**: `pnpm build` (full workspace)

---

## Phase 3: Integration Testing

### 3.1 Build all packages

```bash
cd packages/mobile
pnpm build
```

### 3.2 TypeScript validation

```bash
pnpm tsc --noEmit
```

### 3.3 iOS build

```bash
cd wallet-mobile/ios
pod install
cd ..
npx react-native run-ios
```

### 3.4 Functional test

Test the proving flow end-to-end on device/simulator.

---

## Key API Changes Reference

| Before | After |
|--------|-------|
| `@aztec/foundation/fields` | `@aztec/foundation/curves/bn254` |
| `@aztec/foundation/crypto` | `@aztec/foundation/crypto/random` |
| `ClientIvcProof` | `ChonkProof` |
| `ClientIvcProofWithPublicInputs` | `ChonkProofWithPublicInputs` |
| `createClientIvcProof()` | `createChonkProof()` |
| `initSRSClientIVC()` | `initSRSChonk()` |
| Copy-pasted kv-store interfaces | `@aztec/kv-store/interfaces` |
| Simulator fork | Standalone `@obsidion/aztec-react-native-simulator` |

---

## Updated Package Structure

After upgrade, the mobile workspace will have:

```
packages/mobile/
├── aztec/                                # Forks (reduced!)
│   ├── bb-rn.js/                         # @aztec/bb.js fork (JSI native)
│   └── foundation/                       # @aztec/foundation fork
│   # REMOVED: pxe/                       # No longer needed!
│   # REMOVED: simulator/                 # Replaced by standalone pkg
│
├── noir/                                 # Noir native modules (unchanged)
│   ├── acvm_rn_js/
│   └── noirc_abi_rn/
│
├── obsidion/                             # Standalone packages (all injectable)
│   ├── aztec-react-native-prover/        # PrivateKernelProver impl
│   ├── aztec-react-native-simulator/     # CircuitSimulator impl (NEW!)
│   ├── aztec-sqlite-store/               # AztecAsyncKVStore impl
│   ├── front-core-mobile/
│   └── aztec-contracts-mobile/
│
└── wallet-mobile/                        # React Native app
```

**Benefits**:
- Fewer forks to maintain (2 instead of 4)
- All mobile-specific logic in standalone packages
- Cleaner dependency graph

---

## Risk Assessment

| Package | Risk | Notes |
|---------|------|-------|
| aztec-sqlite-store | Low | Interface update + one method |
| aztec-react-native-simulator | Low | Extract existing code to standalone |
| aztec-react-native-prover | High | Interface + conversion changes |
| foundation | High | Major restructuring |
| pxe | Low | Just delete the fork |
| simulator (fork) | Low | Just delete after standalone extraction |

---

## Checklist

- [ ] **aztec-sqlite-store**: Remove interfaces/, use `@aztec/kv-store/interfaces`, add `getValueCountAsync()`
- [ ] **aztec-react-native-simulator**: Create new standalone package, copy ACVMRNSimulator
- [ ] **aztec-react-native-prover**: Rename `createClientIvcProof` → `createChonkProof`, update conversions
- [ ] **foundation**: Restructure fields → curves/bn254, update crypto imports
- [ ] **Delete simulator fork**: After standalone package is working
- [ ] **Delete pxe fork**: Use injection via PXECreationOptions
- [ ] **Update pnpm.overrides**: Remove pxe and simulator overrides
- [ ] **Integration test**: Build and test on iOS device

**Total Estimated Time**: 4-6 hours (assuming no unexpected issues in prover conversions)

---

## Phase 4: Xcode 26.2 & React Native Upgrade (Optional but Recommended)

### 4.1 Why Upgrade React Native?

**Current versions:**
- React Native: `0.74.5`
- Expo SDK: `51`
- Xcode: `26.2` (just upgraded)

**Issue**: React Native 0.74.x has known compatibility issues with Xcode 26.x:
- Metal compiler errors with GPU libraries (Reanimated, Skia, Lottie)
- Swift module caching/linking errors
- Simulator performance degradation

**Recommendation**: Upgrade to React Native **0.81+** which has explicit Xcode 26 support.

### 4.2 React Native Upgrade Path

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

### 4.3 Key Library Updates

| Library | Current | Target | Notes |
|---------|---------|--------|-------|
| react-native | 0.74.5 | 0.81.x | Xcode 26 support |
| expo | ~51.0.0 | ~53.0.0 | Match RN version |
| react-native-reanimated | ~3.10.1 | ~3.16+ | Metal fixes |
| @op-engineering/op-sqlite | ^10.1.0 | ^15.2.2 | Latest stable |

---

## Phase 5: Storage Solution Evaluation

### 5.1 Current Setup: op-sqlite

**Current**: `@op-engineering/op-sqlite@^10.1.0`
**Latest**: `15.2.2` (released Jan 8, 2026)

**Pros of op-sqlite:**
- High performance JSI bindings
- Full SQLite feature set
- Good for complex queries (multi-map, ranges)
- Active maintenance

**Cons:**
- Heavier than simple KV stores
- More complex setup

### 5.2 Alternatives Evaluation

| Solution | Type | JSI | Performance | Use Case |
|----------|------|-----|-------------|----------|
| **op-sqlite** | SQL DB | Yes | Excellent | Complex queries, large datasets |
| **react-native-mmkv** | KV Store | Yes | Fastest | Simple KV, small data |
| **expo-sqlite** | SQL DB | Yes (new) | Good | Expo-managed projects |
| **WatermelonDB** | ORM | Yes | Good | Offline-first with sync |

### 5.3 Analysis: Should We Switch?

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

### 5.4 Recommended Storage Changes

```json
// package.json update
{
  "dependencies": {
    "@op-engineering/op-sqlite": "^15.2.2"  // Upgrade from ^10.1.0
  }
}
```

**After upgrade, verify:**
- SQLite version compatibility
- Any API changes between v10 and v15
- Performance regression testing

### 5.5 Future Consideration: Hybrid Approach

For maximum performance, consider:

```typescript
// Use MMKV for hot data (session, preferences)
import { MMKV } from 'react-native-mmkv';
const mmkv = new MMKV();

// Use op-sqlite for cold data (notes, nullifiers, sync state)  
import { createStore } from '@obsidion/aztec-sqlite-store';
const pxeStore = await createStore('pxe_data', config);
```

This hybrid approach could improve UX for frequently accessed data while maintaining SQLite for the heavy PXE storage needs. Consider this for a future optimization pass.

---

## Updated Checklist

### Aztec Version Bump
- [ ] **aztec-sqlite-store**: Remove interfaces/, use `@aztec/kv-store/interfaces`, add `getValueCountAsync()`
- [ ] **aztec-react-native-simulator**: Create new standalone package, copy ACVMRNSimulator
- [ ] **aztec-react-native-prover**: Rename `createClientIvcProof` → `createChonkProof`, update conversions
- [ ] **foundation**: Restructure fields → curves/bn254, update crypto imports
- [ ] **Delete simulator fork**: After standalone package is working
- [ ] **Delete pxe fork**: Use injection via PXECreationOptions
- [ ] **Update pnpm.overrides**: Remove pxe and simulator overrides

### Xcode 26.2 Compatibility (Optional)
- [ ] **Upgrade React Native**: 0.74.5 → 0.81.x
- [ ] **Upgrade Expo SDK**: 51 → 53
- [ ] **Update native dependencies**: Reanimated, etc.
- [ ] **Test Metal shader compilation**: Verify GPU libraries work

### Storage Updates
- [ ] **Upgrade op-sqlite**: 10.1.0 → 15.2.2
- [ ] **Verify API compatibility**: Check for breaking changes
- [ ] **Performance test**: Benchmark after upgrade

### Integration Testing
- [ ] **Build all packages**: `pnpm build`
- [ ] **TypeScript check**: `pnpm tsc --noEmit`
- [ ] **iOS build**: `pod install && npx expo run:ios`
- [ ] **Functional test**: End-to-end proving flow on device

---

## Estimated Timeline

| Phase | Task | Time |
|-------|------|------|
| 1 | Standalone packages (store, simulator, prover) | 2-3 hours |
| 2 | Foundation fork update | 1-2 hours |
| 3 | Integration testing | 1 hour |
| 4 | React Native upgrade (optional) | 2-4 hours |
| 5 | Storage upgrade + testing | 1 hour |
| **Total** | | **7-11 hours**
