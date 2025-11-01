# KV-Store Performance Optimization Analysis

**Date**: October 29, 2025  
**Problem**: Contract artifact reads taking 1.5-7s each, totaling ~25s per transaction

---

## Current Implementation

### Architecture

```
PXE → ContractDataProvider.getContractArtifact(classId)
  → AztecSQLiteStore.openMap("contractArtifacts").getAsync(classId)
    → SQLite: SELECT value FROM kv_data WHERE slot = ?
      → msgpackr.unpack(blob) → ContractArtifact
```

### Technology Stack

- **DB**: SQLite via `@op-engineering/op-sqlite` (React Native)
- **Serialization**: `msgpackr` (MessagePack binary format)
- **Storage**: Base64-encoded msgpack blobs in TEXT columns
- **Location**: App's Documents directory (iOS) / Internal storage (Android)

---

## Performance Bottlenecks Identified

### 1. **Serialization Overhead** (Estimated: 20-30% of read time)

**Current Flow**:

```
SQLite BLOB (base64 TEXT)
  → Buffer.from(str, 'base64')  [~100-200ms for 1MB]
  → msgpackr.unpack()            [~50-100ms for 1MB]
  → ensureBuffers()              [~20-50ms for nested Buffers]
```

**Problem**: Triple conversion for large artifacts (Token contract ~1-2MB)

**Evidence from logs**:

- Token contract (24 functions): 6.8s read time
- Smaller contracts (1-7 functions): 0.7-1.9s read time
- **Correlation**: ~300ms per function on average

### 2. **No In-Memory Caching** (Estimated: 100% of repeated reads)

**Current Behavior**:

- `ContractDataProvider` caches `PrivateFunctionsTree` (post-processing)
- **Does NOT cache** raw `ContractArtifact` from DB
- Each call to `getDebugFunctionName` re-reads from SQLite
- Each call to `getFunctionMembershipWitness` re-reads from SQLite

**Impact**:

- 2 DB reads per function execution (debug name + membership witness)
- Token contract: 6.8s × 2 = 13.6s wasted on duplicate reads

### 3. **Synchronous Deserialization on Main Thread** (Estimated: 10-20% of read time)

**Problem**:

- `msgpackr.unpack()` is CPU-intensive for large blobs
- Runs on React Native JS thread (blocks UI)
- No worker thread offloading

**Evidence**:

- Gaps in logs suggest event loop delays
- Larger artifacts correlate with longer read times

### 4. **No Prepared Statements / Query Optimization**

**Current**: Each `getAsync()` creates a new query

```typescript
await db.get("SELECT value FROM kv_data WHERE slot = ?", [slot])
```

**Better**: Prepared statement reuse (SQLite feature)

```typescript
const stmt = db.prepare("SELECT value FROM kv_data WHERE slot = ?")
const row = stmt.get(slot)
```

### 5. **Base64 Encoding Overhead**

**Why it exists**: `op-sqlite` returns BLOBs as strings, not binary **Cost**: ~33% size increase +
encode/decode CPU time

**Alternative**: Store as HEX (2x size but faster decode) or fix `op-sqlite` to return Uint8Array

---

## Optimization Strategies (Priority Order)

### 🎯 **Phase 1: In-Memory Caching (Immediate - 50% reduction)**

**Implementation**:

```typescript
// In ContractDataProvider
private artifactCache = new Map<string, ContractArtifact>()

async getContractArtifact(classId: Fr): Promise<ContractArtifact | undefined> {
  const key = classId.toString()

  // Check cache first
  if (this.artifactCache.has(key)) {
    return this.artifactCache.get(key)
  }

  // Read from DB
  const artifact = await this.#contractArtifacts.getAsync(key)

  // Cache it
  if (artifact) {
    this.artifactCache.set(key, artifact)
  }

  return artifact
}
```

**Expected Savings**:

- Eliminates duplicate reads for `getDebugFunctionName`
- ~12.5 seconds saved per transaction (50% of DB time)

**Risk**: Low - simple LRU cache, memory usage ~5-10MB for 5 contracts

---

### 🎯 **Phase 2: Skip Debug Names in Production (Immediate - 20% reduction)**

**Implementation**: ✅ **ALREADY DONE** in `private_kernel_execution_prover.ts`

```typescript
const functionName = __DEV__
  ? await this.oracle.getDebugFunctionName(...)
  : `${contractAddress}:${functionSelector}`
```

**Expected Savings**:

- ~12.5 seconds saved per transaction
- Zero DB reads for debug names in production

**Risk**: None - debug names only used for logging

---

### 🎯 **Phase 3: Pre-warm Cache at App Startup (Medium - 20% reduction)**

**Implementation**:

```typescript
// In PXE initialization
export async function warmContractCache(pxe: PXE) {
  const knownContracts = ["ObsidionAccount", "DevModule", "ObsidionDeployerFPC", "Dripper", "Token"]

  for (const name of knownContracts) {
    const instances = await pxe.getContractInstances()
    for (const instance of instances) {
      // Trigger cache load
      await pxe.getContractArtifact(instance.currentContractClassId)
    }
  }
}
```

**Expected Savings**:

- First transaction: No savings (cache miss)
- Subsequent transactions: ~12.4 seconds saved (all cache hits)

**Risk**: Low - adds 5-10s to app startup, but amortized over many transactions

---

### 🎯 **Phase 4: Optimize Serialization (Hard - 10-15% reduction)**

**Option A: Switch to JSON** (Simpler but larger)

```typescript
// In SQLite store
async set(key: K, val: V): Promise<void> {
  const jsonStr = JSON.stringify(val)
  await db.exec("INSERT OR REPLACE INTO kv_data(...) VALUES(...)", [
    slot, container, key, jsonStr, // Store as TEXT
  ])
}

async getAsync(key: K): Promise<V | undefined> {
  const row = await db.get("SELECT value FROM kv_data WHERE slot = ?", [slot])
  return row ? JSON.parse(row.value) : undefined
}
```

**Pros**:

- Faster parse/stringify than msgpack+base64
- No Buffer handling issues
- Easier debugging

**Cons**:

- ~2-3x larger storage (not a concern for mobile)
- Loses binary data fidelity (need to handle Buffers specially)

**Option B: Native BLOB Support** (Better but requires native changes)

- Patch `op-sqlite` to return Uint8Array for BLOBs
- Remove base64 encoding step
- Direct msgpack on binary data

**Expected Savings**: ~1-2 seconds per large artifact read

---

### 🎯 **Phase 5: Prepared Statements (Medium - 5-10% reduction)**

**Implementation**:

```typescript
class OPSqliteKVStore {
  private stmtCache = new Map<string, any>()

  private getStmt(sql: string) {
    if (!this.stmtCache.has(sql)) {
      this.stmtCache.set(sql, this.db.prepare(sql))
    }
    return this.stmtCache.get(sql)
  }

  async get(sql: string, params: any[]) {
    const stmt = this.getStmt(sql)
    return stmt.get(...params)
  }
}
```

**Expected Savings**: ~50-100ms per query (reduced parsing overhead)

**Risk**: Medium - need to ensure statement lifecycle management

---

### 🎯 **Phase 6: Worker Thread Deserialization (Hard - 5-10% reduction)**

**Implementation**:

```typescript
// Use React Native Worker or Hermes JSI
import { Worker } from "react-native-workers"

const deserializeWorker = new Worker("./deserialize-worker.js")

async function deserializeInWorker(blob: Uint8Array): Promise<any> {
  return new Promise((resolve) => {
    deserializeWorker.postMessage({ blob })
    deserializeWorker.onmessage = (e) => resolve(e.data)
  })
}
```

**Expected Savings**: Eliminates main thread blocking, improves UI responsiveness

**Risk**: High - React Native worker support is limited, requires careful setup

---

## Recommended Implementation Order

### Immediate (This Week)

1. ✅ **Skip debug names in production** (DONE)
2. **Add in-memory artifact cache** (30 min)
3. **Test and measure** (1 hour)

**Expected Result**: 48s → 23s (52% reduction)

---

### Short-term (Next Sprint)

4. **Pre-warm cache at startup** (2 hours)
5. **Add prepared statement caching** (3 hours)
6. **Test and measure** (2 hours)

**Expected Result**: 23s → 18s (63% total reduction)

---

### Long-term (Future)

7. **Evaluate JSON vs msgpack** (1 week)
8. **Patch op-sqlite for native BLOBs** (2 weeks)
9. **Worker thread deserialization** (2 weeks)

**Expected Result**: 18s → 12s (80% total reduction)

---

## Key Metrics to Track

After each optimization, measure:

```typescript
// Add to ContractDataProvider
private metrics = {
  cacheHits: 0,
  cacheMisses: 0,
  totalReadTime: 0,
  avgReadTime: 0,
}

async getContractArtifact(classId: Fr) {
  const t0 = Date.now()
  const cached = this.artifactCache.has(key)

  if (cached) {
    this.metrics.cacheHits++
  } else {
    this.metrics.cacheMisses++
  }

  const artifact = /* ... */

  const t1 = Date.now()
  this.metrics.totalReadTime += (t1 - t0)
  this.metrics.avgReadTime = this.metrics.totalReadTime / (this.metrics.cacheHits + this.metrics.cacheMisses)

  return artifact
}
```

**Target Metrics**:

- Cache hit rate: >80% after first transaction
- Avg read time: <100ms (cached), <1s (uncached)
- Total witness gen time: <20s (down from 61s)

---

## Alternative: SQLite Performance Tuning

### Pragmas to Test

```sql
PRAGMA journal_mode = WAL;        -- Write-Ahead Logging (faster writes)
PRAGMA synchronous = NORMAL;      -- Less fsync calls
PRAGMA cache_size = -64000;       -- 64MB cache
PRAGMA temp_store = MEMORY;       -- Temp tables in RAM
PRAGMA mmap_size = 30000000000;   -- Memory-mapped I/O
```

**Expected Impact**: 10-20% faster reads, especially for large blobs

---

## Summary

**Current State**: 25s spent on DB reads (41% of total time)

**After Phase 1-2** (Immediate):

- Skip debug names: -12.5s
- In-memory cache: -12.5s
- **Total**: 25s → 0s (100% reduction for repeated reads)
- **Witness gen**: 61s → 36s (41% total reduction)

**After Phase 3-5** (Short-term):

- Pre-warm cache: Amortized savings
- Prepared statements: -1s
- **Witness gen**: 36s → 20s (67% total reduction)

**After Phase 6-9** (Long-term):

- Optimized serialization: -3s
- Worker threads: Better UX
- **Witness gen**: 20s → 15s (75% total reduction)

**Target**: <20s witness generation (vs 61s current, vs 15-20s browser WASM)
