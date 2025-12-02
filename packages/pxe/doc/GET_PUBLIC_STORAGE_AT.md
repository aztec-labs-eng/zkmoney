# Optimizing `getPublicStorageAt` - Parallelization + Caching

**Savings: ~6,000ms (83% reduction!)** - The **#1 HIGHEST IMPACT** optimization! 🚀🚀🚀

---

## ✨ Type-Safe Implementation Note

This optimization adds **`clearTransactionCache()`** to the **`ExecutionDataProvider` interface** for type safety:

```typescript
// In execution_data_provider.ts
export interface ExecutionDataProvider {
  clearTransactionCache(): void;
  // ... other methods ...
}
```

**Benefits:**

- ✅ **Type-safe**: No ugly `(provider as any).clearTransactionCache()` type assertions
- ✅ **Single call site**: All cache clearing in `PXE.#executePrivate()` (transaction lifecycle owner)
- ✅ **Consistent pattern**: Shared approach with Phase 4 (artifact caching)

**Wiring:**

```typescript
// In pxe.ts
async #executePrivate(contractFunctionSimulator: ContractFunctionSimulator, /*...*/) {
  // Clear executionDataProvider cache (type-safe!)
  contractFunctionSimulator.executionDataProvider.clearTransactionCache();
  // ...
}
```

---

## 📊 Impact Analysis

### Current State: 24 Sequential Calls = 7,200ms

**Simulation Phase (`verifyCurrentClassId`):**

- 4 contracts × 3 storage slots **sequential** = 12 calls × 300ms = **3,600ms**

**Witness Generation Phase (`getUpdatedClassIdHints`):**

- 4 contracts × 3 storage slots **sequential** = 12 calls × 300ms = **3,600ms**

**TOTAL: 24 calls × 300ms = 7,200ms (28.3% of total transaction!)** 🚨

---

### After Optimization: Parallel + Cache = 1,200ms

**Simulation Phase:**

- Contract 1: 3 slots **parallel** = **300ms** (cache miss) → cached ✅
- Contract 2: 3 slots **parallel** = **300ms** (cache miss) → cached ✅
- Contract 3: 3 slots **parallel** = **300ms** (cache miss) → cached ✅
- Contract 4: 3 slots **parallel** = **300ms** (cache miss) → cached ✅
- **Subtotal: 1,200ms** (sequential across contracts, parallel per contract)

**Witness Generation Phase:**

- Contract 1: 3 slots = **0ms** (cache hit!) ✅
- Contract 2: 3 slots = **0ms** (cache hit!) ✅
- Contract 3: 3 slots = **0ms** (cache hit!) ✅
- Contract 4: 3 slots = **0ms** (cache hit!) ✅
- **Subtotal: 0ms**

**TOTAL: 1,200ms**

---

### Savings

**7,200ms → 1,200ms**  
**Savings: 6,000ms (83% reduction!)** 🔥🔥🔥

---

## 🔍 Root Cause: Sequential Loop in `readFromTree`

The bottleneck is in `@aztec/stdlib`:

```typescript
// File: @aztec/stdlib/src/delayed_public_mutable/delayed_public_mutable_values.ts
// Line 70-76

static async readFromTree(delayedPublicMutableSlot: Fr, readStorage: (storageSlot: Fr) => Promise<Fr>) {
  const fields = [];
  for (let i = 0; i < DELAYED_PUBLIC_MUTABLE_VALUES_LEN; i++) {
    fields.push(await readStorage(delayedPublicMutableSlot.add(new Fr(i))));  // ← SEQUENTIAL! 🚨
  }
  return DelayedPublicMutableValues.fromFields(fields);
}
```

**DELAYED_PUBLIC_MUTABLE_VALUES_LEN = 3**, so this loop makes 3 sequential network calls!

- Call 1: `await readStorage(slot + 0)` → 300ms
- Call 2: `await readStorage(slot + 1)` → 300ms
- Call 3: `await readStorage(slot + 2)` → 300ms
- **Total: 900ms per contract** (all sequential!)

This is called in:

1. `verifyCurrentClassId` → `readCurrentClassId` → `readFromTree` (4× during simulation)
2. `getUpdatedClassIdHints` → `readFromTree` (4× during witness gen)

**Total: 8 calls × 900ms = 7,200ms!** 🚨

---

## ✅ The Solution: 3 Simple Changes

### Change 1: Parallelize `readFromTree` in `@aztec/stdlib`

**Before:**

```typescript
static async readFromTree(delayedPublicMutableSlot: Fr, readStorage: (storageSlot: Fr) => Promise<Fr>) {
  const fields = [];
  for (let i = 0; i < DELAYED_PUBLIC_MUTABLE_VALUES_LEN; i++) {
    fields.push(await readStorage(delayedPublicMutableSlot.add(new Fr(i))));  // ← Sequential
  }
  return DelayedPublicMutableValues.fromFields(fields);
}
```

**After:**

```typescript
static async readFromTree(delayedPublicMutableSlot: Fr, readStorage: (storageSlot: Fr) => Promise<Fr>) {
  // Launch all reads in parallel
  const promises = [];
  for (let i = 0; i < DELAYED_PUBLIC_MUTABLE_VALUES_LEN; i++) {
    promises.push(readStorage(delayedPublicMutableSlot.add(new Fr(i))));  // ← No await!
  }
  const fields = await Promise.all(promises);  // ← Parallel!
  return DelayedPublicMutableValues.fromFields(fields);
}
```

**Result:** 900ms → 300ms per contract (3× faster!)

---

### Change 2: Add Cache to `PXEOracleInterface`

```typescript
// File: contract_function_simulator/pxe_oracle_interface.ts

export class PXEOracleInterface implements ExecutionDataProvider {
  // NEW: Per-transaction cache for getPublicStorageAt
  private publicStorageCache: Map<string, Promise<Fr>> = new Map();

  // NEW: Clear cache at transaction start
  public clearTransactionCache(): void {
    this.publicStorageCache.clear();
    console.log('[Cache] Cleared transaction cache');
  }

  // MODIFIED: Add caching to getPublicStorageAt
  public async getPublicStorageAt(blockNumber: number, contract: AztecAddress, slot: Fr): Promise<Fr> {
    const header = await this.getAnchorBlockHeader();
    if (blockNumber > header.globalVariables.blockNumber) {
      throw new Error(`Block number ${blockNumber} is higher than current block ${header.globalVariables.blockNumber}`);
    }

    // Check cache first
    const cacheKey = `${blockNumber}:${contract.toString()}:${slot.toString()}`;
    if (this.publicStorageCache.has(cacheKey)) {
      console.log(`[Cache] HIT: slot=${slot.toString().slice(0, 10)}...`);
      return await this.publicStorageCache.get(cacheKey)!; // ← Cache hit!
    }

    // Cache miss - fetch and cache the PROMISE (not the value!)
    console.log(`[Cache] MISS: slot=${slot.toString().slice(0, 10)}... (fetching from node)`);
    const t0 = Date.now();
    const promise = this.aztecNode.getPublicStorageAt(blockNumber, contract, slot);
    this.publicStorageCache.set(cacheKey, promise); // ← Cache the promise!

    const result = await promise;
    const t1 = Date.now();
    console.log(`[Perf][Oracle][Node] getPublicStorageAt: ${t1 - t0}ms`);
    console.log(
      `[StorageRead][SIMULATION] contract=${contract.toString().slice(0, 10)}... slot=${slot
        .toString()
        .slice(0, 10)}... value=${result.toString().slice(0, 10)}...`,
    );
    return result;
  }
}
```

**Key:** We cache **promises**, not values! This ensures if multiple parallel calls request the same slot, they all await the same promise (no duplicate fetches).

---

### Change 3: Wire `PrivateKernelOracleImpl` to Use Shared Cache

**Before:**

```typescript
export class PrivateKernelOracleImpl implements PrivateKernelOracle {
  constructor(
    private node: AztecNode,
    private contractDataProvider: ContractDataProvider,
    private blockNumber: number,
  ) {}

  public async getUpdatedClassIdHints(contractAddress: AztecAddress): Promise<UpdatedClassIdHints> {
    // ...

    // Direct node call - BYPASSES CACHE!
    const readStorage = (storageSlot: Fr) =>
      this.node.getPublicStorageAt(this.blockNumber, ProtocolContractAddress.ContractInstanceRegistry, storageSlot);

    const delayedPublicMutableValues = await DelayedPublicMutableValues.readFromTree(
      delayedPublicMutableSlot,
      readStorage,
    );

    // ...
  }
}
```

**After:**

```typescript
export class PrivateKernelOracleImpl implements PrivateKernelOracle {
  constructor(
    private node: AztecNode,
    private contractDataProvider: ContractDataProvider,
    private executionDataProvider: ExecutionDataProvider, // ← ADD THIS!
    private blockNumber: number,
  ) {}

  public async getUpdatedClassIdHints(contractAddress: AztecAddress): Promise<UpdatedClassIdHints> {
    // ...

    // Use executionDataProvider - USES CACHE!
    const readStorage = (storageSlot: Fr) =>
      this.executionDataProvider.getPublicStorageAt(
        this.blockNumber,
        ProtocolContractAddress.ContractInstanceRegistry,
        storageSlot,
      );

    const delayedPublicMutableValues = await DelayedPublicMutableValues.readFromTree(
      delayedPublicMutableSlot,
      readStorage, // ← Now uses cached version!
    );

    // ...
  }
}
```

**Where to wire it up:**

```typescript
// File: pxe.ts, in #prove() method (line 377)

async #prove(...) {
  const simulationAnchorBlock = privateExecutionResult.getSimulationAnchorBlockNumber();

  // Get the same executionDataProvider instance used in simulation
  const pxeOracleInterface = this.#getSimulatorForTx().executionDataProvider;

  const kernelOracle = new PrivateKernelOracleImpl(
    this.node,
    this.contractDataProvider,
    pxeOracleInterface,  // ← Pass the SAME instance with cache!
    simulationAnchorBlock,
  );

  // ...
}
```

---

## 🏗️ How It Works

### During Simulation (Contract 1):

```
verifyCurrentClassId(Contract1)
  └─ readCurrentClassId
     └─ DelayedPublicMutableValues.readFromTree
        └─ Promise.all([  ← PARALLEL!
             getPublicStorageAt(slot+0),  // Cache MISS → fetch → 300ms
             getPublicStorageAt(slot+1),  // Cache MISS → fetch → 300ms
             getPublicStorageAt(slot+2),  // Cache MISS → fetch → 300ms
           ])
        └─ All 3 fetches happen in parallel
        └─ Total: 300ms (1 network round-trip)
        └─ All 3 values cached ✅
```

### During Witness Gen (Contract 1):

```
getUpdatedClassIdHints(Contract1)
  └─ DelayedPublicMutableValues.readFromTree
     └─ Promise.all([  ← PARALLEL!
          getPublicStorageAt(slot+0),  // Cache HIT → instant!
          getPublicStorageAt(slot+1),  // Cache HIT → instant!
          getPublicStorageAt(slot+2),  // Cache HIT → instant!
        ])
     └─ Total: 0ms (all from cache) ✅
```

### Complete Flow:

```
Simulation:
  Contract 1: 300ms (fetch + cache)
  Contract 2: 300ms (fetch + cache)
  Contract 3: 300ms (fetch + cache)
  Contract 4: 300ms (fetch + cache)
  = 1,200ms

Witness Gen:
  Contract 1: 0ms (cache hit)
  Contract 2: 0ms (cache hit)
  Contract 3: 0ms (cache hit)
  Contract 4: 0ms (cache hit)
  = 0ms

TOTAL: 1,200ms (was 7,200ms)
Savings: 6,000ms (83%) 🚀
```

---

## 🎯 Architecture: Single Shared Cache

```
PXE.proveTx()
│
├─ executionDataProvider (PXEOracleInterface) ← SINGLE CACHE HERE!
│  └─ publicStorageCache: Map<string, Promise<Fr>>
│
├─ #executePrivate (Simulation)
│  │
│  ├─ 1. clearTransactionCache()  ← Clear cache at start (type-safe!)
│  │
│  └─ ContractFunctionSimulator.run()
│     │
│     └─ verifyCurrentClassId() × 4 contracts (sequential)
│        └─ readFromTree → Promise.all([...])  ← Parallel per contract!
│           ├─ getPublicStorageAt(slot+0) → Cache MISS → Fetch → Cache ✅
│           ├─ getPublicStorageAt(slot+1) → Cache MISS → Fetch → Cache ✅
│           └─ getPublicStorageAt(slot+2) → Cache MISS → Fetch → Cache ✅
│           = 300ms per contract × 4 = 1,200ms total
│
└─ #prove (Witness Generation)
   └─ PrivateKernelExecutionProver.proveWithKernels()
      └─ PrivateKernelOracleImpl (uses same executionDataProvider!)
         └─ getUpdatedClassIdHints() × 4 contracts
            └─ readFromTree → Promise.all([...])  ← Parallel per contract!
               ├─ getPublicStorageAt(slot+0) → Cache HIT! ✅
               ├─ getPublicStorageAt(slot+1) → Cache HIT! ✅
               └─ getPublicStorageAt(slot+2) → Cache HIT! ✅
               = 0ms per contract × 4 = 0ms total
```

**Key Design Principles:**

1. ✅ **Fix the loop** - Parallelize `readFromTree` to use `Promise.all`
2. ✅ **Cache in one place** - `PXEOracleInterface` handles all caching
3. ✅ **Share across phases** - Simulation caches, witness gen reuses
4. ✅ **No prefetching** - Cache happens naturally during simulation
5. ✅ **Clean & simple** - Only 3 small changes needed!

---

## ✅ Implementation Plan

### Step 1: Fix `DelayedPublicMutableValues.readFromTree` (Upstream)

**File:** `@aztec/stdlib/src/delayed_public_mutable/delayed_public_mutable_values.ts`

```typescript
static async readFromTree(delayedPublicMutableSlot: Fr, readStorage: (storageSlot: Fr) => Promise<Fr>) {
  // BEFORE: Sequential loop
  // const fields = [];
  // for (let i = 0; i < DELAYED_PUBLIC_MUTABLE_VALUES_LEN; i++) {
  //   fields.push(await readStorage(delayedPublicMutableSlot.add(new Fr(i))));  // ← Sequential await!
  // }

  // AFTER: Parallel fetches
  const promises = [];
  for (let i = 0; i < DELAYED_PUBLIC_MUTABLE_VALUES_LEN; i++) {
    promises.push(readStorage(delayedPublicMutableSlot.add(new Fr(i))));  // ← No await!
  }
  const fields = await Promise.all(promises);  // ← Parallel await!

  return DelayedPublicMutableValues.fromFields(fields);
}
```

**Impact:** 900ms → 300ms per contract (3× faster!)

---

### Step 2: Add `clearTransactionCache()` to `ExecutionDataProvider` Interface

**File:** `packages/pxe/src/contract_function_simulator/execution_data_provider.ts`

```typescript
export interface ExecutionDataProvider {
  /**
   * Clear the transaction cache.
   * Called at the start of each transaction to ensure fresh state.
   */
  clearTransactionCache(): void;

  // ... existing methods ...
}
```

**Why this matters:**

- ✅ **Type safety:** No need for `(provider as any).clearTransactionCache()` assertions
- ✅ **Interface contract:** All implementations must provide this method
- ✅ **Better tooling:** IDEs can autocomplete and type-check the method

---

### Step 3: Implement Cache in `PXEOracleInterface`

**File:** `packages/pxe/src/contract_function_simulator/pxe_oracle_interface.ts`

```typescript
export class PXEOracleInterface implements ExecutionDataProvider {
  // NEW: Per-transaction cache for getPublicStorageAt
  private publicStorageCache: Map<string, Promise<Fr>> = new Map();

  // NEW: Clear cache at transaction start
  public clearTransactionCache(): void {
    this.publicStorageCache.clear();
    console.log('[Cache] 🧹 Cleared transaction cache');
  }

  // MODIFIED: Add caching to getPublicStorageAt
  public async getPublicStorageAt(blockNumber: number, contract: AztecAddress, slot: Fr): Promise<Fr> {
    const header = await this.getAnchorBlockHeader();
    if (blockNumber > header.globalVariables.blockNumber) {
      throw new Error(`Block number ${blockNumber} is higher than current block ${header.globalVariables.blockNumber}`);
    }

    // Build cache key
    const cacheKey = `${blockNumber}:${contract.toString()}:${slot.toString()}`;

    // Check cache first
    if (this.publicStorageCache.has(cacheKey)) {
      console.log(`[Cache] ✅ HIT: slot=${slot.toString().slice(0, 10)}...`);
      return await this.publicStorageCache.get(cacheKey)!;
    }

    // Cache miss - fetch and cache the PROMISE (not the value!)
    console.log(`[Cache] ❌ MISS: slot=${slot.toString().slice(0, 10)}... (fetching from node)`);
    const t0 = Date.now();
    const promise = this.aztecNode.getPublicStorageAt(blockNumber, contract, slot);
    this.publicStorageCache.set(cacheKey, promise); // ← Cache the promise!

    const result = await promise;
    const t1 = Date.now();
    console.log(`[Perf][Oracle][Node] getPublicStorageAt: ${t1 - t0}ms`);
    console.log(
      `[StorageRead][SIMULATION] contract=${contract.toString().slice(0, 10)}... slot=${slot
        .toString()
        .slice(0, 10)}... value=${result.toString().slice(0, 10)}...`,
    );
    return result;
  }

  // ... rest of class unchanged ...
}
```

**Why cache promises?** If multiple parallel calls request the same slot simultaneously (unlikely but possible), they all await the same promise instead of triggering duplicate fetches.

---

### Step 4: Wire `PrivateKernelOracleImpl` to Use Cache

**File:** `packages/pxe/src/private_kernel/private_kernel_oracle_impl.ts`

**Constructor change:**

```typescript
export class PrivateKernelOracleImpl implements PrivateKernelOracle {
  constructor(
    private node: AztecNode,
    private contractDataProvider: ContractDataProvider,
    private executionDataProvider: ExecutionDataProvider, // ← ADD THIS PARAMETER!
    private blockNumber: number,
  ) {}

  // ... rest of class ...
}
```

**Method change:**

```typescript
  public async getUpdatedClassIdHints(contractAddress: AztecAddress): Promise<UpdatedClassIdHints> {
    const t_total_start = Date.now();
    console.log(`\n[Perf][getUpdatedClassIdHints] ======== Starting for: ${contractAddress} ========`);
  console.log(`[StorageContext] 🔧 PHASE: getUpdatedClassIdHints (WITNESS GENERATION)`);

    const { delayedPublicMutableSlot, delayedPublicMutableHashSlot } =
      await DelayedPublicMutableValuesWithHash.getContractUpdateSlots(contractAddress);

    const hashLeafSlot = await computePublicDataTreeLeafSlot(
      ProtocolContractAddress.ContractInstanceRegistry,
      delayedPublicMutableHashSlot,
    );

    const updatedClassIdWitness = await this.node.getPublicDataWitness(this.blockNumber, hashLeafSlot);

    if (!updatedClassIdWitness) {
      throw new Error(`No public data tree witness found for ${hashLeafSlot}`);
    }

    // BEFORE (direct node call - BYPASSES CACHE):
    // const readStorage = (storageSlot: Fr) =>
    //   this.node.getPublicStorageAt(this.blockNumber, ProtocolContractAddress.ContractInstanceRegistry, storageSlot);

  // AFTER (use cached executionDataProvider):
    const readStorage = (storageSlot: Fr) =>
      this.executionDataProvider.getPublicStorageAt(
        this.blockNumber,
        ProtocolContractAddress.ContractInstanceRegistry,
        storageSlot,
      );

    const delayedPublicMutableValues = await DelayedPublicMutableValues.readFromTree(
      delayedPublicMutableSlot,
    readStorage,  // ← Now uses cached version!
    );

    const t_total_end = Date.now();
    console.log(`[Perf][getUpdatedClassIdHints] TOTAL: ${t_total_end - t_total_start}ms\n`);

    return new UpdatedClassIdHints(
      new MembershipWitness(
        PUBLIC_DATA_TREE_HEIGHT,
        updatedClassIdWitness.index,
        updatedClassIdWitness.siblingPath.toTuple(),
      ),
      updatedClassIdWitness.leafPreimage,
      delayedPublicMutableValues,
    );
}
```

**Wiring in PXE:**

```typescript
// File: packages/pxe/src/pxe.ts, in #prove() method

async #prove(
  txExecutionRequest: TxExecutionRequest,
  proofCreator: PrivateKernelProver,
  privateExecutionResult: PrivateExecutionResult,
  config: PrivateKernelExecutionProverConfig,
): Promise<PrivateKernelExecutionProofOutput<PrivateKernelTailCircuitPublicInputs>> {
  const simulationAnchorBlock = privateExecutionResult.getSimulationAnchorBlockNumber();

  // BEFORE (line 377-382):
  // const kernelOracle = new PrivateKernelOracleImpl(
  //   this.contractDataProvider,
  //   this.keyStore,
  //   this.node,
  //   simulationAnchorBlock,
  // );

  // AFTER: Pass the same executionDataProvider used in simulation
  // Get the simulator we used for execution (it has the cache!)
  const contractFunctionSimulator = this.#getSimulatorForTx();

  const kernelOracle = new PrivateKernelOracleImpl(
    this.node,
    this.contractDataProvider,
    contractFunctionSimulator.executionDataProvider,  // ← Same instance with cache!
    simulationAnchorBlock,
  );

  const kernelTraceProver = new PrivateKernelExecutionProver(kernelOracle, proofCreator, !this.proverEnabled);
  this.log.debug(`Executing kernel trace prover (${JSON.stringify(config)})...`);
  return await kernelTraceProver.proveWithKernels(txExecutionRequest.toTxRequest(), privateExecutionResult, config);
}
```

**CRITICAL:** We need to ensure we pass the **same** `PXEOracleInterface` instance that was used during simulation, so it has the cached values!

---

## 🎯 Expected Results

### Timing Breakdown:

**Before Optimization:**

```
verifyCurrentClassId (Contract 1):
  └─ readFromTree: await slot+0 (300ms) → await slot+1 (300ms) → await slot+2 (300ms) = 900ms

verifyCurrentClassId (Contract 2): 900ms
verifyCurrentClassId (Contract 3): 900ms
verifyCurrentClassId (Contract 4): 900ms
Simulation total: 3,600ms

getUpdatedClassIdHints (Contract 1):
  └─ readFromTree: await slot+0 (300ms) → await slot+1 (300ms) → await slot+2 (300ms) = 900ms

getUpdatedClassIdHints (Contract 2): 900ms
getUpdatedClassIdHints (Contract 3): 900ms
getUpdatedClassIdHints (Contract 4): 900ms
Witness gen total: 3,600ms

TOTAL: 7,200ms
```

**After Optimization:**

```
[Cache] 🧹 Cleared transaction cache

Simulation:
  verifyCurrentClassId (Contract 1):
    └─ readFromTree: Promise.all([slot+0, slot+1, slot+2]) = 300ms ← 3 parallel fetches
    └─ [Cache] ❌ MISS × 3 → ✅ CACHED

  verifyCurrentClassId (Contract 2): 300ms ← Cache miss, parallel fetch
  verifyCurrentClassId (Contract 3): 300ms ← Cache miss, parallel fetch
  verifyCurrentClassId (Contract 4): 300ms ← Cache miss, parallel fetch
  Subtotal: 1,200ms

Witness Gen:
  getUpdatedClassIdHints (Contract 1):
    └─ readFromTree: Promise.all([slot+0, slot+1, slot+2]) = 0ms ← Cache hits!
    └─ [Cache] ✅ HIT × 3

  getUpdatedClassIdHints (Contract 2): 0ms ← Cache hit
  getUpdatedClassIdHints (Contract 3): 0ms ← Cache hit
  getUpdatedClassIdHints (Contract 4): 0ms ← Cache hit
  Subtotal: 0ms

TOTAL: 1,200ms
```

**Savings: 7,200ms → 1,200ms = 6,000ms (83% reduction!)** 🔥🔥🔥

---

## 🔧 Implementation Checklist

### Changes Needed:

- [ ] **Upstream (`@aztec/stdlib`):**
  - [ ] Modify `DelayedPublicMutableValues.readFromTree` to use `Promise.all`
- [ ] **PXE (`packages/pxe`):**
  - [ ] ✅ **Add `clearTransactionCache()` to `ExecutionDataProvider` interface** (type-safe!)
  - [ ] Add `publicStorageCache: Map<string, Promise<Fr>>` to `PXEOracleInterface`
  - [ ] Implement `clearTransactionCache()` method in `PXEOracleInterface`
  - [ ] Modify `getPublicStorageAt` to check cache first, then fetch and cache
  - [ ] Add `executionDataProvider` parameter to `PrivateKernelOracleImpl` constructor
  - [ ] Update `getUpdatedClassIdHints` to use `executionDataProvider` instead of direct `node` calls
  - [ ] Wire up `executionDataProvider` in `PXE.#prove()` method
  - [ ] Call `clearTransactionCache()` at start of `PXE.#executePrivate()`

### Files to Modify:

1. `node_modules/@aztec/stdlib/src/delayed_public_mutable/delayed_public_mutable_values.ts` (upstream)
2. `packages/pxe/src/contract_function_simulator/execution_data_provider.ts` ← **NEW: Add interface method**
3. `packages/pxe/src/contract_function_simulator/pxe_oracle_interface.ts`
4. `packages/pxe/src/private_kernel/private_kernel_oracle_impl.ts`
5. `packages/pxe/src/pxe.ts`

---

## 🎯 Success Criteria

After implementation, your logs should show:

```
[Cache] 🧹 Cleared transaction cache

# During simulation - Contract 1
[Cache] ❌ MISS: slot=0x13f0c58e... (fetching from node)
[Cache] ❌ MISS: slot=0x13f0c58e... (fetching from node)
[Cache] ❌ MISS: slot=0x13f0c58e... (fetching from node)
[Perf][Oracle][Node] getPublicStorageAt: 300ms  ← Only 1 timing for all 3!

# During simulation - Contract 2, 3, 4
[Cache] ❌ MISS × 3 per contract (300ms each)

# During witness gen - ALL CONTRACTS
[Cache] ✅ HIT: slot=0x13f0c58e...  ← Instant!
[Cache] ✅ HIT: slot=0x13f0c58e...  ← Instant!
[Cache] ✅ HIT: slot=0x13f0c58e...  ← Instant!
(Repeat for all 4 contracts, all instant!)

[Perf][getUpdatedClassIdHints] readFromTree (3× getPublicStorageAt): 0ms  ← Cache hits!
```

**Expected improvement: 25.4s → 19.4s (23.6% faster!)** 🚀

---

## 🚀 Combined Impact with Other Optimizations

### Individual Optimizations:

1. **This optimization:** Parallelize + Cache `getPublicStorageAt` → Save **6,000ms (23.6%)**
2. **Phase 2:** Batch `storePendingTaggedLogs` → Save **3,350ms (13.2%)**
3. **Phase 4:** Parallelize `resetBuilder.build` hints → Save **342ms (1.3%)**

### Combined Impact:

```
Current:  25,437ms (100%)
This opt:  -6,000ms (23.6%) → 19,437ms
Phase 2:   -3,350ms (13.2%) → 16,087ms
Phase 4:     -342ms (1.3%)  → 15,745ms

TOTAL SAVINGS: 9,692ms (38.1% faster!)
25.4s → 15.7s 🚀🚀🚀
```

---

## 💡 Why This Approach Is Perfect

### ✅ Advantages:

1. **Simple** - Only 3 small changes
2. **No prefetching logic** - Cache happens naturally
3. **No address extraction** - No fragile payload decoding
4. **Format-agnostic** - Works for any entrypoint format
5. **Upstream fix** - Benefits all users of `@aztec/stdlib`
6. **No overhead** - Zero additional computation
7. **Robust** - Fallback to fetch if cache misses

### 📊 Why Not 300ms (Full Parallel)?

We can't fetch all 4 contracts in parallel during simulation because:

- We discover nested contract addresses **during execution**
- Contract 2 address is only known after Contract 1 executes
- So simulation is still sequential across contracts (1,200ms)
- But witness gen gets ALL cache hits (0ms)!

---

## 🎓 Technical Deep Dive

### Why Promise Caching?

```typescript
// Cache the promise, not the value!
const promise = this.aztecNode.getPublicStorageAt(...);
this.publicStorageCache.set(cacheKey, promise);
```

**Scenario:** `readFromTree` launches 3 parallel `getPublicStorageAt` calls for the same contract.

**Without promise caching:**

```
Call 1: Check cache (empty) → Fetch from node
Call 2: Check cache (empty) → Fetch from node  ← Duplicate!
Call 3: Check cache (empty) → Fetch from node  ← Duplicate!
Result: 3 fetches for 3 different slots ✅ (This is OK)
```

**With promise caching:**

```
Call 1: Check cache (empty) → Fetch from node → Cache promise
Call 2: Check cache (empty) → Fetch from node → Cache promise
Call 3: Check cache (empty) → Fetch from node → Cache promise
Result: Still 3 fetches, but protects against accidental duplicates ✅
```

The promise caching is a safety measure - it doesn't affect our use case but prevents bugs if the same slot is requested multiple times simultaneously.

---

## 🔄 Lifecycle Flow

```
PXE.proveTx(txRequest)
│
├─ 1. Create simulator with fresh PXEOracleInterface
│    └─ const simulator = this.#getSimulatorForTx()
│
├─ 2. Execute private (simulation phase)
│    └─ simulator.run()
│       ├─ clearTransactionCache()  ← Clear any stale cache
│       └─ Execute functions (4 contracts)
│          ├─ Contract 1: readFromTree → 3 parallel fetches → 300ms → cache ✅
│          ├─ Contract 2: readFromTree → 3 parallel fetches → 300ms → cache ✅
│          ├─ Contract 3: readFromTree → 3 parallel fetches → 300ms → cache ✅
│          └─ Contract 4: readFromTree → 3 parallel fetches → 300ms → cache ✅
│          Total: 1,200ms
│
└─ 3. Prove (witness generation phase)
   └─ this.#prove()
      ├─ Get the same simulator.executionDataProvider (with cache!)
      ├─ Create PrivateKernelOracleImpl(node, contractData, executionDataProvider, blockNum)
      └─ proveWithKernels()
         └─ getUpdatedClassIdHints() × 4
            ├─ Contract 1: readFromTree → 3 cache hits → 0ms ✅
            ├─ Contract 2: readFromTree → 3 cache hits → 0ms ✅
            ├─ Contract 3: readFromTree → 3 cache hits → 0ms ✅
            └─ Contract 4: readFromTree → 3 cache hits → 0ms ✅
            Total: 0ms
```

---

## ⚠️ Important Notes

### 1. Upstream Change Required

The `readFromTree` fix needs to go into `@aztec/stdlib` (upstream dependency). You'll need to:

- Fork/modify `@aztec/stdlib` or
- Submit a PR to Aztec
- For now, you can patch it locally in `node_modules` to test

### 2. Cache Lifetime

The cache lives for **one transaction only**:

- Created fresh in `#getSimulatorForTx()` per transaction
- Cleared at start of `PXE.#executePrivate()` (type-safe via interface!)
- Used during simulation and witness gen
- Discarded after transaction completes

### 3. Thread Safety

Since PXE uses `SerialQueue` (line 217 in pxe.ts), transactions are processed **one at a time**. No concurrent transaction issues! ✅

---

## 🤔 Why Not Pre-fetch All and Cache?

### Previous Approach (Abandoned)

Our initial plan was to **pre-fetch all 24 `getPublicStorageAt` calls upfront** at the beginning of `PXE.#executePrivate()`:

1. Extract all target contract addresses from `TxExecutionRequest`
2. Compute all storage slots (4 contracts × 3 slots = 12 unique slots)
3. Launch all 24 calls in parallel with `Promise.all()`
4. Cache results for later use

**Expected result:** 7,920ms → 330ms (single parallel batch)

### Why This Doesn't Work

**Problem 1: PXE doesn't have access to raw contract addresses**

- PXE only receives `TxExecutionRequest` (which contains `argsOfCalls`)
- Contract addresses are embedded **inside** the encoded function arguments
- We don't have direct access to the list of contracts that will be called

**Problem 2: Extracting addresses from `argsOfCalls` is fragile**

To extract target addresses, we'd need to:

```typescript
// Decode the entrypoint payload to find nested call targets
const entrypointPayload = txRequest.argsOfCalls[maxCalls];
const targetAddress = entrypointPayload.values[offset + 2]; // ← Hardcoded assumption!
```

**Why this is unreliable:**

- Hardcoded assumptions about payload structure (field positions, array lengths)
- Different entrypoint formats would break this logic
- Changes to entrypoint contract would silently fail
- No type safety or validation
- Maintenance nightmare

**Problem 3: Alternative requires massive upstream refactor**

The "proper" solution would be:

- Modify PXE interface to accept raw `contractAddresses: AztecAddress[]` parameter
- Update all entrypoint contracts to pass this list
- Update all PXE callers (wallets, SDKs) to extract and pass addresses
- **This is a huge refactor across multiple upstream packages** ❌

### Why Current Approach Is Better

**✅ No address extraction needed** - Addresses are discovered naturally during execution

**✅ No fragile payload decoding** - Works for any entrypoint format

**✅ No upstream API changes** - Only internal PXE changes

**✅ Simple & robust** - Just fix the loop and add caching

**✅ Still achieves 83% reduction** - 7,200ms → 1,200ms is a massive win!

### Trade-off Analysis

| Approach                | Savings         | Complexity | Risk | Upstream Changes  |
| ----------------------- | --------------- | ---------- | ---- | ----------------- |
| **Pre-fetch all**       | 7,590ms (29.8%) | High       | High | Yes (API changes) |
| **Parallelize + Cache** | 6,000ms (23.6%) | Low        | Low  | Yes (stdlib only) |

**Decision:** The 590ms difference (2.3%) is not worth the complexity, fragility, and upstream API changes required by pre-fetching.

---

## 🎉 Summary

**The Magic:**

1. Parallelize the 3 storage reads per contract (`readFromTree` fix)
2. Cache in `PXEOracleInterface` (shared between simulation & witness gen)
3. Wire witness gen to use the same cache

**The Result:**

- Simulation: 1,200ms (4 contracts, each fetches 3 slots in parallel)
- Witness gen: 0ms (all cache hits!)
- **Total savings: 6,000ms (83% reduction!)** 🚀

**Clean, simple, robust!** No prefetching, no address extraction, just parallelize the loop and cache! 🎯
