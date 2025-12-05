# PXE Performance Documentation

Performance analysis and optimization guide for the Aztec PXE (Private eXecution Environment).

---

## 📊 Quick Stats

**Token Transfer Transaction:**

- **Before:** 22,851ms
- **After:** 18,946ms
- **Improvement:** 3,905ms faster (17.1% overall, 48.6% faster witness generation)

**Key Optimization:** Parallel prefetching of UpdatedClassIdHints (saves 3.9 seconds!)

---

## 📁 Documentation Structure

### 1. **OPTIMIZATIONS.md** - Implementation Guide

**Read this to:** Understand and implement the optimizations

**Contents:**

- What optimizations have been implemented
- Detailed code examples and patterns
- How to apply these patterns elsewhere
- Common pitfalls to avoid

### 2. **ANALYSIS.md** - Performance Data & Roadmap

**Read this to:** Understand where time is spent and what to optimize next

**Contents:**

- Detailed performance breakdown of real transaction
- Where 22.8 seconds is spent
- Identified bottlenecks and opportunities
- Future optimization roadmap
- How to collect and analyze performance logs

---

## 🚀 Quick Start

### To Understand Current Performance:

```bash
# Read the analysis
cat doc/ANALYSIS.md
```

Key findings:

- 22.8% of time is getUpdatedClassIdHints (parallelized in mobile ✅)
- ~16% of time is getPublicStorageAt during execution (next target 🎯)
- Actual breakdown is more nuanced than originally thought

### To Implement Optimizations:

```bash
# Read implementation guide
cat doc/OPTIMIZATIONS.md
```

Focus on:

- Section 1: Parallel Prefetching (the big win)
- Section 4: Architecture Patterns (reusable)

### To Compare Code:

```bash
# See actual differences between upstream and mobile
diff -u packages/pxe/src/private_kernel/private_kernel_execution_prover.ts \
        packages/mobile/aztec/pxe/src/private_kernel/private_kernel_execution_prover.ts
```

---

## 🎯 Key Patterns

### Pattern 1: Prefetch (saves 3.9s!)

```typescript
// Collect all resources upfront
const addresses = collectAllContractAddresses();

// Launch ALL fetches immediately
const cache = new Map();
addresses.forEach(addr => {
  cache.set(addr, fetchAsync(addr)); // Don't await!
});

// Later: await when needed
const result = await cache.get(addr);
```

### Pattern 2: Parallel I/O

```typescript
// Bad: Sequential
for (const item of items) await fetch(item);

// Good: Parallel
await Promise.all(items.map(fetch));
```

### Pattern 3: In-Memory Cache

```typescript
async get(key) {
  if (cache.has(key)) return cache.get(key);
  const val = await dbRead(key);
  cache.set(key, val);
  return val;
}
```

---

## 🔍 Performance Logging

The PXE has comprehensive performance logging. Filter by `[Perf]`:

```javascript
// In browser console
logs.filter(l => l.includes('[Perf]'));
```

**Key logs to watch:**

- `[Perf][Kernel][createPrivateCallData] getUpdatedClassIdHints` - Should be ~1,300ms once (parallel), not 4× 1,300ms (sequential)
- `[Perf][Oracle][Node]` - All Node RPC calls
- `[Perf][Kernel] resetBuilder.build` - Currently 980ms, under investigation

---

## 📊 Where Time Is Spent

```
Total Transaction: 22,851ms

Private Execution (14,490ms - 63.4%):
├─ Setup: 1,106ms
│  └─ verifyCurrentClassId: 969ms (3× getPublicStorageAt)
├─ executePrivateFunction: 13,384ms ⚠️ INCLUDES ORACLE CALLS
│  ├─ Pure WASM: ~9,000-10,000ms (estimated)
│  ├─ getPublicStorageAt (during execution): ~3,000-3,500ms
│  └─ DB reads: ~500ms
└─ Teardown: 0.125ms

Witness Generation (8,034ms - 35.2%):
├─ getUpdatedClassIdHints: 5,205ms ⚠️ OPTIMIZED (now 1,300ms)
├─ resetBuilder.build: 980ms 🔍 Under investigation
├─ Kernel circuits: 1,115ms
└─ Other: 734ms
```

**Key Insight:** The 13,384ms "circuit execution" is NOT pure WASM - it includes ~3,500ms of Node RPC calls!

---

## 🎯 Optimization Status

### ✅ Implemented (Mobile)

| Optimization                 | Savings | Status    |
| ---------------------------- | ------- | --------- |
| Parallel UpdatedClassIdHints | 3,905ms | ✅ Mobile |
| In-Memory Caching            | ~120ms  | ✅ Mobile |

### 🎯 Next Targets

| Opportunity                                        | Potential Savings | Priority                    |
| -------------------------------------------------- | ----------------- | --------------------------- |
| Parallel getPublicStorageAt (verifyCurrentClassId) | 645ms             | 🔴 High                     |
| Optimize resetBuilder.build                        | TBD               | 🟡 Medium (needs profiling) |
| Optimize getPublicStorageAt during execution       | ~1,500ms          | 🔴 High                     |

---

## 🤝 Contributing

### Before Optimizing:

1. ✅ Profile with `[Perf]` logs
2. ✅ Identify bottleneck (>100ms)
3. ✅ Calculate potential savings
4. ✅ Estimate effort

### After Optimizing:

1. ✅ Collect before/after logs
2. ✅ Verify savings match estimate
3. ✅ Check for regressions
4. ✅ Update this documentation

---

## 📞 FAQ

**Q: Why is my transaction slower than 18.9s?**  
A: Check if mobile optimizations are active. Look for "Prefetching UpdatedClassIdHints" log. If createPrivateCallData takes ~1,400ms per call, optimizations aren't active.

**Q: What's the theoretical minimum transaction time?**  
A: ~17s, dominated by WASM execution and unavoidable Node RPC calls.

**Q: Should I optimize database reads?**  
A: No. DB reads are only ~3-4% of total time. Focus on Node RPC parallelization.

**Q: Can circuit simulation be optimized?**  
A: Not without protocol changes. WASM is already highly optimized.

---

**Last Updated:** 2025-11-30  
**Status:** Phase 1 complete (parallel prefetch), investigating resetBuilder and execution-phase getPublicStorageAt
