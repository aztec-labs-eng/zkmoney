# PXE Performance Optimizations - Implementation Guide

Complete implementation details for all PXE optimizations identified through performance analysis.

---

## 🎯 Overview

### Phase 1: 🔥 HIGHEST PRIORITY

- **Optimization:** Parallelize + Cache `getPublicStorageAt` calls
- **Impact:** ~6,000ms saved (23.6% of total transaction time)
- **Status:** 🔥 **CRITICAL - Top priority for implementation**

### Phase 2: 🔥 HIGH PRIORITY

- **Optimization:** Batch `storePendingTaggedLogs` calls
- **Impact:** ~3,350ms saved (13.2% of total transaction time)
- **Status:** 🔥 **High priority**

### Phase 3: 🎯 MEDIUM PRIORITY

- **Optimization:** Parallelize resetBuilder hints
- **Impact:** ~342ms saved (1.3% of total transaction time)
- **Status:** 🎯 Medium priority

### Phase 4: 🔥 HIGH PRIORITY

- **Optimization:** Cache contract artifacts in ContractDataProvider
- **Impact:** ~3,408ms saved (13.6% of total transaction time)
- **Status:** 🔥 **High priority** (affects both execution AND witness generation!)

**Total Expected Savings (All Phases):** ~13,100ms (51.5% improvement!)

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

// In pxe.ts (wiring)
async #executePrivate(contractFunctionSimulator: ContractFunctionSimulator, /*...*/) {
  // Clear both caches at transaction start (type-safe!)
  this.contractDataProvider.clearTransactionCache();                    // Phase 4
  contractFunctionSimulator.executionDataProvider.clearTransactionCache(); // Phase 1
  // ...
}
```

---

## Phase 1: Parallelize + Cache getPublicStorageAt 🔥 [HIGHEST PRIORITY]

### The Problem

`getPublicStorageAt` is called **24 times** across a transaction, all sequential!

**Root Cause:** The `DelayedPublicMutableValues.readFromTree()` method in `@aztec/stdlib` uses a sequential loop with `await` for 3 storage slot reads. This is called 8 times (4× simulation, 4× witness gen).

**Total: 8 calls × 3 slots × 300ms = 7,200ms (28.3% of total transaction!)**

### The Solution

**Three simple changes:**

1. **Fix `readFromTree` in `@aztec/stdlib`** - Use `Promise.all` to parallelize the 3 slot fetches (900ms → 300ms per contract)
2. **Add cache to `PXEOracleInterface`** - Cache `getPublicStorageAt` results per transaction
3. **Wire `PrivateKernelOracleImpl`** - Make witness gen use the same cache as simulation

**Result:**

- Simulation: 1,200ms (4 contracts, each fetches 3 slots in parallel)
- Witness gen: 0ms (all cache hits!)
- **Savings: 7,200ms → 1,200ms = 6,000ms (23.6% of total transaction!)**

### Implementation Summary

The implementation involves 6 file changes:

1. Modify `DelayedPublicMutableValues.readFromTree()` to use `Promise.all` (upstream change)
2. Add `clearTransactionCache()` method to `ExecutionDataProvider` interface
3. Add `publicStorageCache` and implement `clearTransactionCache()` in `PXEOracleInterface`
4. Add `executionDataProvider` parameter to `PrivateKernelOracleImpl` constructor
5. Wire up shared `executionDataProvider` in `PXE.#prove()`
6. Call `clearTransactionCache()` at start of `PXE.#executePrivate()` (type-safe, no assertions needed!)

**[📖 See GET_PUBLIC_STORAGE_AT.md for complete implementation details, code snippets, architecture diagrams, and technical deep dive.](./GET_PUBLIC_STORAGE_AT.md)**

---

## Phase 2: Batch storePendingTaggedLogs Calls 🔥 [HIGH PRIORITY]

### The Problem

**Root Cause:** Sequential `await` in a for-loop

**Current code:**

```typescript
// File: pxe_oracle_interface.ts (line 526)
for (let logIndex = 0; logIndex < logsByTags.length; logIndex++) {
  const logsByTag = logsByTags[logIndex];
  if (logsByTag.length > 0) {
    const filteredLogsByBlockNumber = logsByTag.filter(l => l.blockNumber <= maxBlockNumber);

    // ⚠️ Sequential await in loop!
    await this.#storePendingTaggedLogs(
      contractAddress,
      pendingTaggedLogArrayBaseSlot,
      recipient,
      filteredLogsByBlockNumber,
    );
  }
}
// Total: 11 calls × ~335ms = 3,685ms sequential!
```

**Why it's slow:**

- Each call processes 1 log
- Each call does 1 `getTxEffect` (~330ms) + DB write (~5ms)
- **All 11 calls wait for each other sequentially**

**Why it can't be parallelized:**
All calls append to the SAME `pendingTaggedLogArrayBaseSlot`. Running them in parallel would cause a race condition:

```typescript
// appendToCapsuleArray does:
// 1. Read current array length
// 2. Append items starting at currentLength
// 3. Update length

// If run in parallel:
// Call 1 reads length=0, Call 2 reads length=0 (both before either writes!)
// Call 1 writes at position 0, Call 2 overwrites at position 0 ❌
// Result: Lost data!
```

### The Solution

**Batch all logs into ONE call instead!**

```typescript
// BEFORE: 11 sequential calls
for (let logIndex = 0; logIndex < logsByTags.length; logIndex++) {
  await this.#storePendingTaggedLogs(contractAddress, baseSlot, recipient, [oneLog]);
}
// Time: 11 × 335ms = 3,685ms

// AFTER: ONE batched call
const allLogs = [];
for (let logIndex = 0; logIndex < logsByTags.length; logIndex++) {
  const logsByTag = logsByTags[logIndex];
  if (logsByTag.length > 0) {
    const filtered = logsByTag.filter(l => l.blockNumber <= maxBlockNumber);
    allLogs.push(...filtered);
  }
}
await this.#storePendingTaggedLogs(contractAddress, baseSlot, recipient, allLogs);
// Time: ~335ms (all getTxEffect calls parallelized internally)
```

**Savings:** 3,685ms → 335ms = **3,350ms saved (13.2% of total transaction time!)**

### Implementation

**File:** `packages/pxe/src/contract_function_simulator/pxe_oracle_interface.ts`

**Replace lines 526-541 with:**

```typescript
// Collect all logs for this recipient in this window
const allLogsToStore: TxScopedL2Log[] = [];

for (let logIndex = 0; logIndex < logsByTags.length; logIndex++) {
  const logsByTag = logsByTags[logIndex];
  if (logsByTag.length > 0) {
    // Filter out logs newer than anchor block
    const filteredLogsByBlockNumber = logsByTag.filter(l => l.blockNumber <= maxBlockNumber);
    allLogsToStore.push(...filteredLogsByBlockNumber);

    // Track the pre tag for index updates (existing logic)
    const preTagCorrespondingToLog = preTagsForTheWholeWindow[logIndex];
    const initialIndex = initialIndexesMap[preTagCorrespondingToLog.secret.toString()];

    if (
      preTagCorrespondingToLog.index >= initialIndex &&
      (newLargestIndexMapForIteration[preTagCorrespondingToLog.secret.toString()] === undefined ||
        preTagCorrespondingToLog.index >= newLargestIndexMapForIteration[preTagCorrespondingToLog.secret.toString()])
    ) {
      newLargestIndexMapForIteration[preTagCorrespondingToLog.secret.toString()] = preTagCorrespondingToLog.index + 1;

      this.log.debug(
        `Incrementing index to ${preTagCorrespondingToLog.index + 1} at contract ${contractName}(${contractAddress})`,
      );
    }
  }
}

// Store all logs in ONE call (getTxEffect calls parallelized internally)
if (allLogsToStore.length > 0) {
  await this.#storePendingTaggedLogs(contractAddress, pendingTaggedLogArrayBaseSlot, recipient, allLogsToStore);
}
```

### Why This Works

1. **Single transaction:** Only ONE read/write to the capsule array
2. **Parallel `getTxEffect` calls:** Already implemented inside `storePendingTaggedLogs` with `Promise.all`
3. **No race conditions:** Only one call modifies the shared array
4. **Same behavior:** Index tracking logic preserved

---

## Phase 3: Parallelize resetBuilder Hints 🎯 [MEDIUM PRIORITY]

### The Problem

**Current code:**

```typescript
// File: build_private_kernel_reset_private_inputs.ts
async build(oracle: PrivateKernelOracle, noteHashLeafIndexMap: Map<bigint, bigint>) {
  // ... setup code ...

  // ⚠️ Sequential hint generation!
  const noteHashHints = await buildNoteHashReadRequestHintsFromResetActions(
    oracle,
    this.previousKernel.validationRequests.noteHashReadRequests,
    this.previousKernel.end.noteHashes,
    this.noteHashResetActions,
    noteHashLeafIndexMap,
  ); // 334ms

  const nullifierHints = await buildNullifierReadRequestHintsFromResetActions(
    { getNullifierMembershipWitness: getNullifierMembershipWitnessResolver(oracle) },
    this.previousKernel.validationRequests.nullifierReadRequests,
    this.nullifierResetActions,
  ); // 669ms ← BOTTLENECK

  const keys = await getMasterSecretKeysAndAppKeyGenerators(
    this.previousKernel.validationRequests.scopedKeyValidationRequestsAndGenerators,
    dimensions.KEY_VALIDATION,
    oracle,
  ); // 4ms

  // Total: 334 + 669 + 4 = 1,007ms sequential
}
```

**Time:** 1,007ms (12.0% of witness generation, 4.0% of total transaction)

### The Solution

```typescript
async build(oracle: PrivateKernelOracle, noteHashLeafIndexMap: Map<bigint, bigint>) {
  // ... setup code ...

  // ✅ Parallel hint generation!
  const [noteHashHints, nullifierHints, keys] = await Promise.all([
    buildNoteHashReadRequestHintsFromResetActions(
      oracle,
      this.previousKernel.validationRequests.noteHashReadRequests,
      this.previousKernel.end.noteHashes,
      this.noteHashResetActions,
      noteHashLeafIndexMap,
    ),
    buildNullifierReadRequestHintsFromResetActions(
      { getNullifierMembershipWitness: getNullifierMembershipWitnessResolver(oracle) },
      this.previousKernel.validationRequests.nullifierReadRequests,
      this.nullifierResetActions,
    ),
    getMasterSecretKeysAndAppKeyGenerators(
      this.previousKernel.validationRequests.scopedKeyValidationRequestsAndGenerators,
      dimensions.KEY_VALIDATION,
      oracle,
    ),
  ]);

  // Total: max(334, 669, 4) = 669ms parallel

  const result = new PrivateKernelResetCircuitPrivateInputs(
    previousKernelData,
    paddedSideEffects,
    new PrivateKernelResetHints(
      noteHashHints,
      nullifierHints,
      keys,
      this.transientDataSquashingHints,
      this.validationRequestsSplitCounter,
    ) as PrivateKernelResetHints<64, 64, 64, 64, 64, 64>,
    dimensions,
  );

  return result;
}
```

**Savings:** 1,007ms → 669ms = **338ms saved (1.3% of total transaction time)**

### Implementation

**File:** `packages/pxe/src/private_kernel/hints/build_private_kernel_reset_private_inputs.ts`

Simply wrap the three sequential `await` calls in `Promise.all()`.

---

## Phase 4: Cache Contract Artifacts 🔥 [HIGH PRIORITY]

### The Problem

`getContractArtifact()` is called **31 times** across the entire transaction with **NO caching**, causing repeated IndexedDB reads for the same contracts!

**Current behavior:**

```
During Execution (19 calls):
├─ ObsidionAccount: 4 calls = 308ms
├─ DevModule: 4 calls = 246ms
├─ ObsidionDeployerFPC: 4 calls = 269ms
└─ Token: 7 calls = 1,844ms ⚠️ (large contract!)

During Witness Generation (12 calls):
├─ ObsidionAccount: 3 calls = 236ms
├─ DevModule: 3 calls = 153ms
├─ ObsidionDeployerFPC: 3 calls = 172ms
└─ Token: 3 calls = 702ms ⚠️

Total: 31 calls = 3,930ms (15.7% of total transaction!)
```

**Why Token is slow:**

- Token contract artifact is 3-4× larger than other contracts
- IndexedDB deserialization: O(artifact size)
- Average read times:
  - Small contracts: ~60-80ms per read
  - Token contract: ~220-265ms per read ⚠️

### The Solution

Add in-memory caching to `ContractDataProvider` to store artifacts after first read:

```typescript
export class ContractDataProvider {
  /** In-memory cache for contract artifacts to avoid repeated DB reads */
  #artifactCache: Map<string, ContractArtifact> = new Map();

  public async getContractArtifact(contractClassId: Fr): Promise<ContractArtifact | undefined> {
    const key = contractClassId.toString();

    // Check in-memory cache first
    if (this.#artifactCache.has(key)) {
      return this.#artifactCache.get(key); // ← Instant! 0ms
    }

    // Cache miss - read from DB
    const contract = await this.#contractArtifacts.getAsync(key);
    const artifact = contract && contractArtifactFromBuffer(Buffer.from(contract));

    // Store in cache for future use
    if (artifact) {
      this.#artifactCache.set(key, artifact);
    }

    return artifact;
  }
}
```

**Result:**

```
With caching, first access per contract reads from DB, all subsequent = 0ms:

During Execution (19 calls):
├─ ObsidionAccount: 80ms (1st) + 0ms + 0ms + 0ms = 80ms (was 308ms)
├─ DevModule: 79ms (1st) + 0ms + 0ms + 0ms = 79ms (was 246ms)
├─ ObsidionDeployerFPC: 99ms (1st) + 0ms + 0ms + 0ms = 99ms (was 269ms)
└─ Token: 264ms (1st) + 0ms × 6 = 264ms (was 1,844ms) ✅

During Witness Generation (12 calls):
└─ All 12 calls = 0ms (cache hits!) ✅ (was 1,263ms)

Total: 522ms (down from 3,930ms)
```

**Savings: 3,930ms → 522ms = 3,408ms saved (13.6% of total transaction time!)** 🚀

### Implementation

**File:** `packages/pxe/src/storage/contract_data_provider/contract_data_provider.ts`

⚠️ **Important:** Use **per-transaction caching** (not persistent) due to large artifact sizes (2-6MB each)!

**Step 1: Add cache property + clear method**

```typescript
export class ContractDataProvider {
  // ... existing properties ...

  /** In-memory cache for contract artifacts (per-transaction, cleared between txs) */
  #artifactCache: Map<string, ContractArtifact> = new Map();

  /**
   * Clear the artifact cache at the start of each transaction.
   * IMPORTANT: Artifacts can be 2-6MB each, so we clear per-tx to avoid memory bloat.
   */
  public clearTransactionCache(): void {
    this.#artifactCache.clear();
  }

  // ... rest of class ...
}
```

**Step 2: Modify `getContractArtifact()` method**

Add caching logic (check cache → read from DB → store in cache):

```typescript
public async getContractArtifact(contractClassId: Fr): Promise<ContractArtifact | undefined> {
  const key = contractClassId.toString();

  // Check in-memory cache first
  if (this.#artifactCache.has(key)) {
    return this.#artifactCache.get(key);  // ← Cache hit! 0ms
  }

  // Cache miss - read from DB
  const contract = await this.#contractArtifacts.getAsync(key);
  const artifact = contract && contractArtifactFromBuffer(Buffer.from(contract));

  // Store in cache for rest of transaction
  if (artifact) {
    this.#artifactCache.set(key, artifact);
  }

  return artifact;
}
```

**Step 3: Wire up cache clearing in PXE**

Clear the cache at the start of each transaction execution:

```typescript
// File: packages/pxe/src/pxe.ts

async #executePrivate(
  contractFunctionSimulator: ContractFunctionSimulator,
  txRequest: TxExecutionRequest,
  scopes?: AztecAddress[],
) {
  // Clear both caches at transaction start
  // Phase 4: artifact cache
  this.contractDataProvider.clearTransactionCache();

  // Phase 1: executionDataProvider cache (type-safe now!)
  contractFunctionSimulator.executionDataProvider.clearTransactionCache();

  // ... rest of method ...
}
```

**Why this is cleaner:**

- ✅ **Type-safe:** `clearTransactionCache()` is now part of the `ExecutionDataProvider` interface
- ✅ **No type assertions:** No ugly `(this.executionDataProvider as any)` needed
- ✅ **Single location:** All cache clearing happens in one place (PXE owns transaction lifecycle)
- ✅ **Consistent pattern:** Both artifact cache and storage cache cleared at transaction start

**Why per-transaction caching:**

- Artifacts are **2-6MB each** (Token = ~4-6MB!)
- 4 contracts × 5MB = **20MB per transaction** in memory
- Persistent cache could grow to hundreds of MB with many contracts
- Per-transaction cache: auto-clears after each tx, no memory leak risk
- Still saves 27 out of 31 reads (87% reduction!) within the transaction

**Optional enhancements** (lower priority):

- `#contractClassCache` - Cache computed contract classes (saves ~3ms, much smaller size)
- Only cache lightweight computed data, not raw artifacts

### Why This Works

1. **No stale data risk:** Contract artifacts are immutable (class ID never changes)
2. **Memory efficient:** Per-transaction cache holds ~20MB, then auto-clears (vs persistent cache growing indefinitely)
3. **Automatic cleanup:** Cache cleared at start of each transaction via `clearTransactionCache()`
4. **Standard pattern:** Same approach as `publicStorageCache` in `PXEOracleInterface`
5. **Huge impact:** Eliminates 27 out of 31 IndexedDB reads (87% reduction!) within a transaction
6. **Benefits both phases:** Saves time in execution (1,845ms) AND witness generation (1,263ms)
7. **No memory leaks:** Unlike persistent cache, per-tx cache can't grow unbounded

---

## 📊 Expected Performance After All Optimizations

```
CURRENT (Upstream):
Total: 25,437ms
├─ Sync: 1,027ms
├─ Private Execution: 16,031ms
│  ├─ getPublicStorageAt (verifyCurrentClassId): 3,960ms (sequential)
│  └─ utilityFetchTaggedLogs: 7,787ms
│     └─ storePendingTaggedLogs: 3,685ms (sequential)
└─ Witness Generation: 8,379ms
   ├─ getUpdatedClassIdHints: 5,169ms
   │  └─ readFromTree (getPublicStorageAt): 3,860ms (sequential)
   └─ resetBuilder hints: 1,004ms (sequential)

AFTER PHASE 1 (+ Parallelize/Cache getPublicStorageAt):
Total: 19,437ms (-23.6%)
├─ Sync: 1,027ms
├─ Private Execution: 11,031ms ✓
│  ├─ getPublicStorageAt (cached): 1,200ms (parallel) ✓
│  └─ utilityFetchTaggedLogs: 7,787ms
└─ Witness Generation: 7,379ms ✓
   ├─ getUpdatedClassIdHints: 4,169ms ✓
   │  └─ readFromTree (cached): 0ms ✓
   └─ resetBuilder hints: 1,004ms

AFTER PHASE 2 (+ Batch storePendingTaggedLogs):
Total: 16,087ms (-36.8%)
├─ Sync: 1,027ms
├─ Private Execution: 7,681ms ✓
│  ├─ getPublicStorageAt (cached): 1,200ms
│  └─ utilityFetchTaggedLogs: 4,437ms ✓
│     └─ storePendingTaggedLogs: 335ms (batched) ✓
└─ Witness Generation: 7,379ms

AFTER PHASE 3 (+ Parallel resetBuilder hints):
Total: 15,745ms (-38.1%)
├─ Sync: 1,027ms
├─ Private Execution: 7,681ms
│  └─ utilityFetchTaggedLogs: 4,437ms
└─ Witness Generation: 7,037ms ✓
   ├─ getUpdatedClassIdHints: 4,169ms
   └─ resetBuilder hints: 662ms (parallel) ✓

AFTER PHASE 4 (+ Cache contract artifacts):
Total: 12,337ms (-51.5%)
├─ Sync: 1,027ms
├─ Private Execution: 5,536ms ✓
│  ├─ getPublicStorageAt (cached): 1,200ms
│  ├─ utilityFetchTaggedLogs: 4,437ms
│  └─ getContractArtifact: 522ms (was 2,667ms) ✓
└─ Witness Generation: 5,774ms ✓
   ├─ getUpdatedClassIdHints: 4,169ms
   ├─ resetBuilder hints: 662ms
   ├─ getContractArtifact: 0ms (all cache hits!) ✓ (was 1,263ms)
   └─ Other (tree building, hashing): ~943ms

THEORETICAL BEST CASE:
Total: ~10,000ms (-60.7%)
├─ Pure WASM: ~6,000ms (floor, cannot optimize)
├─ Essential Node RPC: ~3,000ms (minimized)
└─ Other: ~1,000ms
```

**Total Improvement:** 25,437ms → 12,337ms = **13,100ms saved (51.5% faster!)**

---

## 🚀 Implementation Roadmap

### 🔥 PHASE 1: HIGHEST PRIORITY

- [ ] **Parallelize + Cache getPublicStorageAt** (will save 6,000ms)
  - Priority: ⚡ **HIGHEST - Do this FIRST**
  - Complexity: Medium (3 file changes + 1 upstream change)
  - Risk: Low (cache cleared per transaction)
  - Files: `@aztec/stdlib`, `pxe_oracle_interface.ts`, `private_kernel_oracle_impl.ts`, `pxe.ts`, `contract_function_simulator.ts`
  - Estimated time: 4-6 hours
  - **Note:** Requires upstream change to `@aztec/stdlib`

### 🔥 PHASE 2: HIGH PRIORITY

- [ ] **Batch storePendingTaggedLogs calls** (will save 3,350ms)
  - Priority: ⚡ High
  - Complexity: Low (simple refactor)
  - Risk: Low (no race conditions, preserves behavior)
  - File: `pxe_oracle_interface.ts` line 526
  - Estimated time: 1-2 hours

### 🎯 PHASE 3: MEDIUM PRIORITY

- [ ] **Parallelize resetBuilder hints** (will save 342ms)
  - Priority: Medium
  - Complexity: Low
  - Risk: Very Low (independent operations)
  - File: `build_private_kernel_reset_private_inputs.ts`
  - Estimated time: 1 hour

### 🔥 PHASE 4: HIGH PRIORITY

- [ ] **Cache contract artifacts in ContractDataProvider** (will save 3,408ms)
  - Priority: ⚡ **High** (13.6% savings!)
  - Complexity: Low (simple in-memory Map)
  - Risk: Very Low (standard caching pattern)
  - File: `contract_data_provider.ts`
  - Estimated time: 30 minutes
  - **Note:** Affects BOTH execution (saves 1,845ms) AND witness generation (saves 1,263ms)

### 🔍 PHASE 5: INVESTIGATION (FUTURE)

- [ ] Investigate why Token transfer fetches 11 logs vs 1 for fee entrypoint
- [ ] Consider pre-fetching all tagged logs at transaction start
- [ ] Consider batching tree lookups across multiple operations

---

## 📝 Testing & Validation

### Verify Phase 1 (After Implementation)

Look for parallel fetches and cache hits:

```
[Cache] 🧹 Cleared transaction cache

# During simulation - Contract 1
[Cache] ❌ MISS: slot=0x13f0c58e... (fetching from node)
[Cache] ❌ MISS: slot=0x13f0c58e... (fetching from node)
[Cache] ❌ MISS: slot=0x13f0c58e... (fetching from node)
[Perf][Oracle][Node] getPublicStorageAt: 300ms  ← Only 1 timing for all 3!

# During witness gen - ALL CONTRACTS
[Cache] ✅ HIT: slot=0x13f0c58e...  ← Instant!
[Perf][getUpdatedClassIdHints] readFromTree: 0ms  ← Cache hits!
```

### Verify Phase 2 (After Implementation)

Look for batched storage:

```
[Perf][storePendingTaggedLogs] getTxEffect (Node RPC): ~330ms (11 logs)  ← Single call!
[Perf][syncTaggedLogs] ├─ Store logs (DB): ~335ms  ← Not 3,685ms!
```

### Verify Phase 3 (After Implementation)

Look for parallel hints:

```
[Perf][ResetBuilder] All hints generation (parallel): ~669ms (not 1,007ms!)
```

### Verify Phase 4 (After Implementation)

Look for cache clearing + artifact cache hits:

```
# At transaction start
[ContractDataProvider] 🧹 Cleared artifact cache (per-transaction)

# During Execution - First access per contract + cache hits
[Perf][ContractDataProvider][getContractArtifact] ObsidionAccount (classId=...): 80ms
[Perf][ContractDataProvider][getContractArtifact] ObsidionAccount (Cache hit!): 0ms ✅ (was 89ms)
[Perf][ContractDataProvider][getContractArtifact] ObsidionAccount (Cache hit!): 0ms ✅ (was 52ms)

[Perf][ContractDataProvider][getContractArtifact] Token (classId=...): 264ms
[Perf][ContractDataProvider][getContractArtifact] Token (Cache hit!): 0ms ✅ (was 223ms)
[Perf][ContractDataProvider][getContractArtifact] Token (Cache hit!): 0ms ✅ (was 224ms)
...6 more Token cache hits (was 1,844ms total, now 264ms!)

# During Witness Gen - ALL cache hits!
[Perf][ContractDataProvider][getContractArtifact] ObsidionAccount (Cache hit!): 0ms ✅ (was 72ms)
[Perf][ContractDataProvider][getContractArtifact] DevModule (Cache hit!): 0ms ✅ (was 49ms)
[Perf][ContractDataProvider][getContractArtifact] Token (Cache hit!): 0ms ✅ (was 200ms)

# Total improvement across entire transaction
31 calls: 522ms (was 3,930ms) = 3,408ms saved! 🚀
```

---

## 🛠️ Implementation Notes

### Common Patterns

**Parallelizing Independent Operations:**

```typescript
// BEFORE
const a = await fetchA();
const b = await fetchB();
const c = await fetchC();

// AFTER
const [a, b, c] = await Promise.all([fetchA(), fetchB(), fetchC()]);
```

**Transaction-Level Caching:**

```typescript
private cache = new Map<string, Promise<T>>();

async getCached(key: string, fetcher: () => Promise<T>): Promise<T> {
  if (!this.cache.has(key)) {
    this.cache.set(key, fetcher());
  }
  return await this.cache.get(key);
}

// Clear at transaction start
// ✅ TIP: Add clearTransactionCache() to your interface for type safety!
public clearTransactionCache(): void {
  this.cache.clear();
}
```

**Example: Adding to interface for type safety**

```typescript
// In execution_data_provider.ts
export interface ExecutionDataProvider {
  /**
   * Clear the transaction cache.
   * Called at the start of each transaction to ensure fresh state.
   */
  clearTransactionCache(): void;

  // ... other methods ...
}

// Now you can call it without type assertions:
executionDataProvider.clearTransactionCache(); // ✅ Type-safe!
// Instead of:
(executionDataProvider as any).clearTransactionCache(); // ❌ Ugly, not type-safe
```

### Avoiding Race Conditions

**DON'T parallelize operations that share mutable state:**

```typescript
// ❌ BAD: Multiple operations appending to same array
await Promise.all(items.map(item => appendToArray(item)));

// ✅ GOOD: Batch into single operation
await appendToArray(items);
```

**DON'T cache mutable data across transactions:**

```typescript
// ❌ BAD: Cache persists across transactions
private globalCache = new Map<string, ClassId>();

// ✅ GOOD: Cache cleared per transaction
clearCacheForNewTransaction() {
  this.transactionCache.clear();
}
```

### Why Promise Caching?

Cache **promises**, not values! This prevents duplicate in-flight requests:

```typescript
// If multiple calls happen simultaneously, they all await the same promise
const promise = this.aztecNode.getPublicStorageAt(...);
this.publicStorageCache.set(cacheKey, promise);
```

---

## 🔗 Related Documentation

- **ANALYSIS.md** - Detailed performance breakdown and findings
- **GET_PUBLIC_STORAGE_AT.md** - Full technical details for Phase 1 optimization
- **README.md** - Overview of logging infrastructure

---

**Last Updated:** 2025-12-01  
**Status:** All phases documented, ready for implementation  
**Next Action:** Implement Phase 1 (parallelize + cache getPublicStorageAt) - Expected 6.0s savings!

**Priority Order:**

1. 🥇 Phase 1: getPublicStorageAt optimization (6,000ms / 23.6%)
2. 🥈 Phase 4: Cache contract artifacts (3,408ms / 13.6%) ⚡ **ELEVATED TO HIGH!**
3. 🥉 Phase 2: Batch storePendingTaggedLogs (3,350ms / 13.2%)
4. 🎯 Phase 3: Parallelize resetBuilder hints (342ms / 1.3%)

**Combined savings: 13,100ms (51.5% faster!) → 25.4s → 12.3s** 🚀🚀🚀
