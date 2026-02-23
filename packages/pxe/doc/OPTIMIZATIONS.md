# PXE Performance Optimizations - Implementation Guide

Complete implementation details for all PXE optimizations identified through performance analysis.

**✅ Status: ALL PHASES IMPLEMENTED (as of version 3.0.0-devnet.20251212)**

---

## 🎯 Overview

### Phase 1: 🔥 HIGHEST PRIORITY ✅ IMPLEMENTED

- **Optimization:** Parallelize + Cache `getPublicStorageAt` calls
- **Impact:** ~6,000ms saved (23.6% of total transaction time)
- **Status:** ✅ **IMPLEMENTED**

### Phase 2: 🔥 HIGH PRIORITY ✅ IMPLEMENTED

- **Optimization:** Batch `storePendingTaggedLogs` calls
- **Impact:** ~3,350ms saved (13.2% of total transaction time)
- **Status:** ✅ **IMPLEMENTED**

### Phase 3: 🎯 MEDIUM PRIORITY ✅ IMPLEMENTED

- **Optimization:** Parallelize resetBuilder hints
- **Impact:** ~342ms saved (1.3% of total transaction time)
- **Status:** ✅ **IMPLEMENTED**

### Phase 4: 🔥 HIGH PRIORITY ✅ IMPLEMENTED

- **Optimization:** Cache contract artifacts in ContractDataProvider
- **Impact:** ~3,408ms saved (13.6% of total transaction time)
- **Status:** ✅ **IMPLEMENTED**

**Total Expected Savings (All Phases):** ~13,100ms (51.5% improvement!)

---

## 📁 Files Modified (Quick Reference for Future Version Bumps)

When bumping PXE version, apply optimizations to these files:

```
packages/pxe/src/
├── utils/
│   └── perf_logger.ts                   # NEW: Performance logging utility
├── contract_function_simulator/
│   ├── execution_data_provider.ts       # Add clearTransactionCache() to interface
│   ├── pxe_oracle_interface.ts          # Add publicStorageCache + batching
│   └── oracle/
│       └── private_execution.ts         # Add readDelayedPublicMutableValuesParallel()
├── private_kernel/
│   ├── private_kernel_oracle_impl.ts    # Add executionDataProvider param
│   └── hints/
│       └── build_private_kernel_reset_private_inputs.ts  # Promise.all
├── storage/
│   └── contract_data_provider/
│       └── contract_data_provider.ts    # Add #artifactCache
└── pxe.ts                               # Wire everything together + perf logging
```

---

## 🔧 Implementation Note

**Phase 1 and Phase 4** both use a **type-safe `clearTransactionCache()`** method added to the `ExecutionDataProvider` interface. This ensures:

✅ **Type safety** - No ugly `(provider as any).clearTransactionCache()` type assertions  
✅ **Single call site** - All cache clearing happens in `PXE.#executePrivate()` (transaction lifecycle owner)  
✅ **Consistent pattern** - Both `publicStorageCache` (Phase 1) and `artifactCache` (Phase 4) follow the same approach

```typescript
// In execution_data_provider.ts (interface)
export interface ExecutionDataProvider {
  clearTransactionCache(): void;
  // ... other methods ...
}

// In pxe.ts (wiring) - Note the signature change!
async #executePrivate(
  contractFunctionSimulator: ContractFunctionSimulator,
  executionDataProvider: PXEOracleInterface,  // ← Added parameter
  txRequest: TxExecutionRequest,
  scopes?: AztecAddress[],
) {
  // Clear both caches at transaction start (type-safe!)
  this.contractDataProvider.clearTransactionCache();    // Phase 4
  executionDataProvider.clearTransactionCache();        // Phase 1
  // ...
}
```

---

## Phase 1: Parallelize + Cache getPublicStorageAt 🔥 ✅ IMPLEMENTED

### The Problem

`getPublicStorageAt` is called **24 times** across a transaction, all sequential!

**Root Cause:** The `DelayedPublicMutableValues.readFromTree()` method in `@aztec/stdlib` uses a sequential loop with `await` for 3 storage slot reads. This is called 8 times (4× simulation, 4× witness gen).

**Total: 8 calls × 3 slots × 300ms = 7,200ms (28.3% of total transaction!)**

### The Solution (ACTUAL IMPLEMENTATION)

**⚠️ IMPORTANT:** Instead of modifying upstream `@aztec/stdlib`, we created a **local parallel helper function**.

**Files changed:**

1. `execution_data_provider.ts` - Add `clearTransactionCache()` to interface + change `BlockNumber` → `BlockParameter`
2. `pxe_oracle_interface.ts` - Add `publicStorageCache` Map + implement caching in `getPublicStorageAt()`
3. `private_execution.ts` - Add `readDelayedPublicMutableValuesParallel()` helper function
4. `private_kernel_oracle_impl.ts` - Add `executionDataProvider` parameter + use parallel reads
5. `pxe.ts` - Wire everything: modify `#getSimulatorForTx`, `#executePrivate`, `#prove`

### Step-by-Step Implementation

#### Step 1: Add `clearTransactionCache()` to interface

**File:** `packages/pxe/src/contract_function_simulator/execution_data_provider.ts`

```typescript
// Add import for BlockParameter
import type { BlockParameter, L2Block } from '@aztec/stdlib/block';

export interface ExecutionDataProvider {
  /**
   * Clear the transaction cache.
   * Called at the start of each transaction to ensure fresh state.
   */
  clearTransactionCache(): void;

  // ... other methods ...

  // Change BlockNumber to BlockParameter for compatibility
  getPublicStorageAt(blockNumber: BlockParameter, contract: AztecAddress, slot: Fr): Promise<Fr>;
}
```

#### Step 2: Add cache to `PXEOracleInterface`

**File:** `packages/pxe/src/contract_function_simulator/pxe_oracle_interface.ts`

```typescript
export class PXEOracleInterface implements ExecutionDataProvider {
  /** Per-transaction cache for getPublicStorageAt calls to avoid duplicate network requests */
  private publicStorageCache: Map<string, Promise<Fr>> = new Map();

  constructor(/* ... */) {}

  /**
   * Clear the public storage cache at the start of each transaction.
   */
  public clearTransactionCache(): void {
    this.publicStorageCache.clear();
  }

  public async getPublicStorageAt(blockNumber: BlockParameter, contract: AztecAddress, slot: Fr): Promise<Fr> {
    const header = await this.getAnchorBlockHeader();
    if (blockNumber !== 'latest' && blockNumber > header.globalVariables.blockNumber) {
      throw new Error(`Block number ${blockNumber} is higher than current block ${header.globalVariables.blockNumber}`);
    }

    // Check cache first
    const cacheKey = `${blockNumber}:${contract.toString()}:${slot.toString()}`;
    if (this.publicStorageCache.has(cacheKey)) {
      return await this.publicStorageCache.get(cacheKey)!;
    }

    // Cache miss - fetch and cache the PROMISE (not the value!)
    const promise = this.aztecNode.getPublicStorageAt(blockNumber, contract, slot);
    this.publicStorageCache.set(cacheKey, promise);
    return await promise;
  }
}
```

#### Step 3: Add parallel helper function

**File:** `packages/pxe/src/contract_function_simulator/oracle/private_execution.ts`

```typescript
// Add imports
import type { BlockParameter } from '@aztec/stdlib/block';
import {
  DELAYED_PUBLIC_MUTABLE_VALUES_LEN,
  DelayedPublicMutableValues,
  DelayedPublicMutableValuesWithHash,
} from '@aztec/stdlib/delayed-public-mutable';

// Add this function after verifyCurrentClassId()
/**
 * Parallel version of DelayedPublicMutableValues.readFromTree()
 * Uses Promise.all to fetch all storage slots in parallel instead of sequentially.
 * This is ~3x faster (900ms → 300ms per contract).
 */
export async function readDelayedPublicMutableValuesParallel(
  delayedPublicMutableSlot: Fr,
  readStorage: (storageSlot: Fr) => Promise<Fr>,
): Promise<DelayedPublicMutableValues> {
  // Launch all reads in parallel (instead of sequential await in stdlib)
  const promises = [];
  for (let i = 0; i < DELAYED_PUBLIC_MUTABLE_VALUES_LEN; i++) {
    promises.push(readStorage(delayedPublicMutableSlot.add(new Fr(i))));
  }
  const fields = await Promise.all(promises);
  return DelayedPublicMutableValues.fromFields(fields);
}

// Also update readCurrentClassId signature
export async function readCurrentClassId(
  contractAddress: AztecAddress,
  instance: ContractInstance,
  executionDataProvider: ExecutionDataProvider | AztecNode,
  blockNumber: BlockParameter,  // ← Changed from BlockNumber
  timestamp: UInt64,
) {
  // ... implementation unchanged ...
}
```

#### Step 4: Modify `PrivateKernelOracleImpl`

**File:** `packages/pxe/src/private_kernel/private_kernel_oracle_impl.ts`

```typescript
// Add imports
import type { ExecutionDataProvider } from '../contract_function_simulator/execution_data_provider.js';
import { readDelayedPublicMutableValuesParallel } from '../contract_function_simulator/oracle/private_execution.js';

// Remove unused import (no longer needed)
// import { DelayedPublicMutableValues, ... } from '@aztec/stdlib/delayed-public-mutable';
import { DelayedPublicMutableValuesWithHash } from '@aztec/stdlib/delayed-public-mutable';

export class PrivateKernelOracleImpl implements PrivateKernelOracle {
  constructor(
    private contractDataProvider: ContractDataProvider,
    private keyStore: KeyStore,
    private node: AztecNode,
    private executionDataProvider: ExecutionDataProvider,  // ← ADD THIS
    private blockNumber: BlockParameter = 'latest',
    private log = createLogger('pxe:kernel_oracle'),
  ) {}

  public async getUpdatedClassIdHints(contractAddress: AztecAddress): Promise<UpdatedClassIdHints> {
    const { delayedPublicMutableSlot, delayedPublicMutableHashSlot } =
      await DelayedPublicMutableValuesWithHash.getContractUpdateSlots(contractAddress);

    // ... witness fetching unchanged ...

    // Use executionDataProvider (with cache) instead of direct node calls
    const readStorage = (storageSlot: Fr) =>
      this.executionDataProvider.getPublicStorageAt(
        this.blockNumber,
        ProtocolContractAddress.ContractInstanceRegistry,
        storageSlot,
      );
    // Use parallel version for 3x speedup + cache hits
    const delayedPublicMutableValues = await readDelayedPublicMutableValuesParallel(
      delayedPublicMutableSlot,
      readStorage,
    );

    return new UpdatedClassIdHints(/* ... */);
  }
}
```

#### Step 5: Wire everything in `pxe.ts`

**File:** `packages/pxe/src/pxe.ts`

```typescript
// Modify #getSimulatorForTx to return both simulator and executionDataProvider
#getSimulatorForTx(overrides?: { contracts?: ContractOverrides }): {
  simulator: ContractFunctionSimulator;
  executionDataProvider: PXEOracleInterface;
} {
  const pxeOracleInterface = new PXEOracleInterface(/* ... */);
  return {
    simulator: new ContractFunctionSimulator(pxeOracleInterface, this.simulator),
    executionDataProvider: pxeOracleInterface,
  };
}

// Modify #executePrivate signature
async #executePrivate(
  contractFunctionSimulator: ContractFunctionSimulator,
  executionDataProvider: PXEOracleInterface,  // ← ADD THIS
  txRequest: TxExecutionRequest,
  scopes?: AztecAddress[],
): Promise<PrivateExecutionResult> {
  // Clear both caches at transaction start
  this.contractDataProvider.clearTransactionCache();    // Phase 4
  executionDataProvider.clearTransactionCache();        // Phase 1

  // ... rest unchanged ...
}

// Modify #prove to accept executionDataProvider
async #prove(
  txExecutionRequest: TxExecutionRequest,
  proofCreator: PrivateKernelProver,
  privateExecutionResult: PrivateExecutionResult,
  executionDataProvider: PXEOracleInterface,  // ← ADD THIS
  config: PrivateKernelExecutionProverConfig,
): Promise<PrivateKernelExecutionProofOutput<PrivateKernelTailCircuitPublicInputs>> {
  const simulationAnchorBlock = privateExecutionResult.getSimulationAnchorBlockNumber();
  const kernelOracle = new PrivateKernelOracleImpl(
    this.contractDataProvider,
    this.keyStore,
    this.node,
    executionDataProvider,  // ← Pass it here
    simulationAnchorBlock,
  );
  // ... rest unchanged ...
}

// Update all call sites (proveTx, profileTx, simulateTx)
// Example for proveTx:
const { simulator: contractFunctionSimulator, executionDataProvider } = this.#getSimulatorForTx();
privateExecutionResult = await this.#executePrivate(
  contractFunctionSimulator,
  executionDataProvider,
  txRequest,
);
const { publicInputs, ... } = await this.#prove(
  txRequest,
  this.proofCreator,
  privateExecutionResult,
  executionDataProvider,  // ← Pass it
  { simulate: false, ... },
);
```

---

## Phase 2: Batch storePendingTaggedLogs Calls 🔥 ✅ IMPLEMENTED

### The Problem

**Root Cause:** Sequential `await` in a for-loop

### Implementation

**File:** `packages/pxe/src/contract_function_simulator/pxe_oracle_interface.ts`

In the `syncTaggedLogs` method, replace the sequential loop with batched collection:

```typescript
// Collect all logs for batched storage
const allLogsToStore: TxScopedL2Log[] = [];

for (let logIndex = 0; logIndex < logsByTags.length; logIndex++) {
  const logsByTag = logsByTags[logIndex];
  if (logsByTag.length > 0) {
    const filteredLogsByBlockNumber = logsByTag.filter(l => l.blockNumber <= maxBlockNumber);

    // Collect logs for batched storage (instead of individual await)
    allLogsToStore.push(...filteredLogsByBlockNumber);

    // ... index tracking logic unchanged ...
  }
}

// Store all logs in ONE batched call
if (allLogsToStore.length > 0) {
  await this.#storePendingTaggedLogs(contractAddress, pendingTaggedLogArrayBaseSlot, recipient, allLogsToStore);
}
```

---

## Phase 3: Parallelize resetBuilder Hints 🎯 ✅ IMPLEMENTED

### Implementation

**File:** `packages/pxe/src/private_kernel/hints/build_private_kernel_reset_private_inputs.ts`

```typescript
async build(oracle: PrivateKernelOracle, noteHashLeafIndexMap: Map<bigint, bigint>) {
  // ... setup code ...

  // ✅ Parallel hint generation with Promise.all
  const [noteHashReadRequestHints, nullifierReadRequestHints, masterSecretKeysAndAppKeyGenerators] = await Promise.all([
    buildNoteHashReadRequestHintsFromResetActions(/* ... */),
    buildNullifierReadRequestHintsFromResetActions(/* ... */),
    getMasterSecretKeysAndAppKeyGenerators(/* ... */),
  ]);

  return new PrivateKernelResetCircuitPrivateInputs(
    previousKernelData,
    paddedSideEffects,
    new PrivateKernelResetHints(
      noteHashReadRequestHints,
      nullifierReadRequestHints,
      masterSecretKeysAndAppKeyGenerators,
      this.transientDataSquashingHints,
    ) as PrivateKernelResetHints<64, 64, 64, 64, 64, 64>,  // ← TYPE CAST REQUIRED!
    dimensions,
  );
}
```

**⚠️ NOTE:** The type cast `as PrivateKernelResetHints<64, 64, 64, 64, 64, 64>` is required because TypeScript widens the array types when using `Promise.all`.

---

## Phase 4: Cache Contract Artifacts 🔥 ✅ IMPLEMENTED

### Implementation

**File:** `packages/pxe/src/storage/contract_data_provider/contract_data_provider.ts`

```typescript
export class ContractDataProvider {
  // ... existing properties ...

  /** Phase 4 optimization: In-memory cache for contract artifacts */
  #artifactCache: Map<string, ContractArtifact> = new Map();

  /**
   * Clear the in-memory artifact cache at the start of each transaction.
   */
  public clearTransactionCache(): void {
    this.#artifactCache.clear();
  }

  public async getContractArtifact(contractClassId: Fr): Promise<ContractArtifact | undefined> {
    const cacheKey = contractClassId.toString();

    // Check in-memory cache first
    if (this.#artifactCache.has(cacheKey)) {
      return this.#artifactCache.get(cacheKey);
    }

    // Cache miss - fetch from IndexedDB
    const contract = await this.#contractArtifacts.getAsync(cacheKey);
    const artifact = contract && contractArtifactFromBuffer(Buffer.from(contract));

    // Store in cache if found
    if (artifact) {
      this.#artifactCache.set(cacheKey, artifact);
    }

    return artifact;
  }
}
```

---

## Performance Logging ✅ IMPLEMENTED

A minimal performance logger was added to track proving times.

### File: `packages/pxe/src/utils/perf_logger.ts`

```typescript
/**
 * Centralized performance logging utility for PXE.
 * Minimal logging - only [Perf][ProveTx] logs are enabled.
 */

// Master toggle - Set to true to enable performance logs
export const LOG_PERF = true;

export const perfLog = {
  log: (..._args: unknown[]) => { /* Disabled */ },
  cache: (..._args: unknown[]) => { /* Disabled */ },
  oracle: (..._args: unknown[]) => { /* Disabled */ },

  /**
   * ProveTx logs - THE ONLY ENABLED LOG
   */
  proveTx: (...args: unknown[]) => {
    if (LOG_PERF) {
      console.log('[Perf][ProveTx]', ...args);
    }
  },
};
```

### Usage in `pxe.ts` `proveTx` method:

```typescript
import { perfLog } from './utils/perf_logger.js';

public proveTx(txRequest: TxExecutionRequest): Promise<TxProvingResult> {
  return this.#putInJobQueue(async () => {
    const t0 = Date.now();
    try {
      const t1 = Date.now();
      await this.synchronizer.sync();
      const t2 = Date.now();
      perfLog.proveTx(`1️⃣ sync ms=${t2 - t1} (${(((t2 - t1) / (t2 - t0)) * 100).toFixed(1)}%)`);

      const { simulator, executionDataProvider } = this.#getSimulatorForTx();
      privateExecutionResult = await this.#executePrivate(simulator, executionDataProvider, txRequest);
      const t3 = Date.now();
      perfLog.proveTx(`2️⃣ #executePrivate ms=${t3 - t2}`);

      const tProveStart = Date.now();
      const { publicInputs, ... } = await this.#prove(/* ... */);
      const tProveEnd = Date.now();
      perfLog.proveTx(`3️⃣ #prove (total) ms=${tProveEnd - tProveStart} ...`);

      const tTotal = Date.now();
      perfLog.proveTx(`✅ TOTAL proveTx ms=${tTotal - t0}`);
      // ...
    }
  });
}
```

**Output:**
```
[Perf][ProveTx] 1️⃣ sync ms=xxx (x.x%)
[Perf][ProveTx] 2️⃣ #executePrivate ms=xxx
[Perf][ProveTx] 3️⃣ #prove (total) ms=xxx (x.x%)
[Perf][ProveTx] ✅ TOTAL proveTx ms=xxx
```

---

## 📊 Expected Performance After All Optimizations

```
CURRENT (Upstream):
Total: 25,437ms

AFTER ALL PHASES:
Total: 12,337ms (-51.5%)
├─ Sync: 1,027ms
├─ Private Execution: 5,536ms ✓
│  ├─ getPublicStorageAt (cached): 1,200ms (parallel) ✓
│  ├─ utilityFetchTaggedLogs: 4,437ms
│  │  └─ storePendingTaggedLogs: 335ms (batched) ✓
│  └─ getContractArtifact: 522ms (was 2,667ms) ✓
└─ Witness Generation: 5,774ms ✓
   ├─ getUpdatedClassIdHints: 4,169ms
   │  └─ readFromTree (cached): 0ms ✓
   ├─ resetBuilder hints: 662ms (parallel) ✓
   └─ getContractArtifact: 0ms (all cache hits!) ✓

**Total Improvement:** 25,437ms → 12,337ms = **13,100ms saved (51.5% faster!)**
```

---

## 🚀 Quick Checklist for Future Version Bumps

When bumping to a new PXE version, apply these changes:

- [ ] **Step 1:** Create `utils/perf_logger.ts` (copy from reference)
- [ ] **Step 2:** Add `clearTransactionCache()` to `ExecutionDataProvider` interface
- [ ] **Step 3:** Add `BlockParameter` import to `execution_data_provider.ts`
- [ ] **Step 4:** Add `publicStorageCache` + `clearTransactionCache()` to `PXEOracleInterface`
- [ ] **Step 5:** Add `readDelayedPublicMutableValuesParallel()` to `private_execution.ts`
- [ ] **Step 6:** Update `readCurrentClassId` to use `BlockParameter`
- [ ] **Step 7:** Add `executionDataProvider` param to `PrivateKernelOracleImpl` constructor
- [ ] **Step 8:** Update `getUpdatedClassIdHints` to use parallel reads
- [ ] **Step 9:** Modify `#getSimulatorForTx` to return `{ simulator, executionDataProvider }`
- [ ] **Step 10:** Update `#executePrivate` signature + add cache clearing
- [ ] **Step 11:** Update `#prove` signature to accept `executionDataProvider`
- [ ] **Step 12:** Update all call sites (proveTx, profileTx, simulateTx)
- [ ] **Step 13:** Add perf logging to `proveTx`
- [ ] **Step 14:** Batch `storePendingTaggedLogs` in `syncTaggedLogs`
- [ ] **Step 15:** Add `Promise.all` to `build_private_kernel_reset_private_inputs.ts`
- [ ] **Step 16:** Add `#artifactCache` to `ContractDataProvider`
- [ ] **Step 17:** Run `pnpm build` and fix any type errors

---

## 🔗 Related Documentation

- **ANALYSIS.md** - Detailed performance breakdown and findings
- **GET_PUBLIC_STORAGE_AT.md** - Full technical details for Phase 1 optimization
- **README.md** - Overview of logging infrastructure

---

**Last Updated:** 2026-01-26
**Status:** ✅ ALL PHASES IMPLEMENTED
**Applied to version:** 3.0.0-devnet.20251212

**Combined savings: 13,100ms (51.5% faster!) → 25.4s → 12.3s** 🚀🚀🚀
