# Kernel Witness Generation - Complete Profiling Guide

**Date**: October 29, 2025  
**Purpose**: Find the missing 50 seconds in kernel witness generation

---

## What We're Looking For

**Current State**: Total witness generation = ~68.5s

- ACVM execution: ~0.3s (0.4%)
- ABI encode/decode: ~1.5s (2.2%)
- getFunctionMembershipWitness: ~13.6s (19.9%)
- **MISSING: ~50s (73%)**

---

## Log Categories to Watch

### 1. Loop Iteration Timing

```
[Perf][Kernel][loop] === Loop iteration start, stack size=N ===
[Perf][Kernel][loop] === Loop iteration END, total ms=X ===
```

**What to check**: Sum all loop iteration totals. This should account for most of the time.

### 2. Per-Loop Breakdown

```
[Perf][Kernel][loop] executionStack.pop ms=X
[Perf][Kernel][loop] executionStack.push (N nested) ms=X
[Perf][Kernel][loop] getDebugFunctionName ms=X
[Perf][Kernel][loop] executionSteps.push ms=X
```

**What to check**: Are these operations taking unexpectedly long? (Should be <10ms each)

### 3. Kernel Circuit Preparation

```
[Perf][Kernel][loop] PrivateKernelData constructor ms=X
[Perf][Kernel][loop] PrivateKernelInitCircuitPrivateInputs constructor ms=X
[Perf][Kernel][loop] PrivateKernelInnerCircuitPrivateInputs constructor ms=X
[Perf][Kernel][loop] pushTestData ms=X
```

**What to check**: Constructor time (should be <100ms). `pushTestData` might be slow if it's
serializing large objects.

### 4. Circuit Generation (ACVM + ABI)

```
[Perf][Kernel][loop] generateInitOutput ms=X
[Perf][Kernel][loop] generateInnerOutput ms=X
[Perf][Kernel][loop] generateResetOutput ms=X
[Perf][Kernel][loop] generateTailOutput ms=X
[Perf][Kernel][loop] generateHidingToPublicOutput ms=X
```

**What to check**: These include ACVM execution + ABI encode/decode. Compare to the existing logs:

```
[Perf][Kernel][generate] PrivateKernelInitArtifact: encode=X exec=Y decode=Z
```

### 5. createPrivateCallData (The 13.6s bottleneck)

```
[Perf][Kernel][prep] TOTAL createPrivateCallData ms=X
  [Perf][Kernel][prep] step=vkAsFieldsMegaHonk ms=Y
  [Perf][Kernel][prep] step=getContractAddressPreimage ms=Y
  [Perf][Kernel][prep] step=getFunctionMembershipWitness ms=Y  ⚠️
  [Perf][Kernel][prep] step=getProtocolContractLeafAndMembershipWitness ms=Y
```

### 6. getFunctionMembershipWitness Deep Dive

```
[Perf][ContractDataProvider] #getPrivateFunctionTreeForClassId cached=true/false classId=...
[Perf][ContractDataProvider] getContractArtifact ms=X
[Perf][ContractDataProvider] PrivateFunctionsTree.create ms=X
[Perf][PrivateFunctionsTree] getContractClassPrivateFunctionFromArtifact (N fns) ms=X
[Perf][PrivateFunctionsTree] computePrivateFunctionsTree (N fns) ms=X
[Perf][PrivateFunctionsTree] computePrivateFunctionLeaf ms=X
[Perf][PrivateFunctionsTree] getTree ms=X
[Perf][ContractDataProvider] tree.getFunctionMembershipWitness ms=X
[Perf][ContractDataProvider] getPrivateFunctionTreeForClassId ms=X
```

**What to check**:

- Is `cached=false` every time? (Bad - no caching working)
- Is `cached=true` after first call? (Good - caching works)
- Which step is slowest: DB read (`getContractArtifact`) or tree construction
  (`computePrivateFunctionsTree`)?

### 7. SchemaFix Overhead (SUSPECTED CULPRIT)

```
[Perf][SchemaFix] TOTAL overhead: Xms across Y calls (Z cleaned)
[Perf][SchemaFix] Breakdown: parse=Xms (Y calls), parseAsync=Xms (Y calls)
```

**What to check**: If this is >5-10 seconds, SchemaFix is a major bottleneck!

### 8. Reset Phase

```
[Perf][Kernel][loop] === Starting FINAL RESET phase ===
[Perf][Kernel][prep] step=resetBuilder.build ms=X
[Perf][Kernel][loop] generateResetOutput ms=X
[Perf][Kernel][loop] FINAL RESET phase total ms=X
```

### 9. Tail & Hiding Phases

```
[Perf][Kernel][loop] === Starting TAIL phase ===
[Perf][Kernel][loop] TAIL phase total ms=X

[Perf][Kernel][loop] === Starting HIDING phase ===
[Perf][Kernel][loop] HIDING phase total ms=X
```

---

## How to Analyze the Logs

### Step 1: Calculate Total Accounted Time

Sum up all the major phases:

```javascript
const loopIterations = /* sum of all "Loop iteration END, total ms=X" */
const finalReset = /* "FINAL RESET phase total ms=X" */
const tail = /* "TAIL phase total ms=X" */
const hiding = /* "HIDING phase total ms=X" */
const schemaFix = /* "[Perf][SchemaFix] TOTAL overhead: Xms" */

const totalAccounted = loopIterations + finalReset + tail + hiding
const totalMeasured = /* "Private kernel witness generation took Xms" */
const missing = totalMeasured - totalAccounted

console.log(`Accounted: ${totalAccounted}ms`)
console.log(`Measured: ${totalMeasured}ms`)
console.log(`Missing: ${missing}ms`)
console.log(`SchemaFix: ${schemaFix}ms`)
```

### Step 2: Identify the Bottleneck

Look for:

1. **Large gaps between timestamps** - indicates unlogged async work
2. **Repeated slow operations** - indicates missing caching
3. **SchemaFix overhead** - if >10s, this is a major issue
4. **Tree construction** - if `computePrivateFunctionsTree` is >5s per contract

### Step 3: Expected Patterns

**Good Pattern** (caching working):

```
[Perf][ContractDataProvider] #getPrivateFunctionTreeForClassId cached=false classId=0x123...
[Perf][ContractDataProvider] getContractArtifact ms=150
[Perf][ContractDataProvider] PrivateFunctionsTree.create ms=1200
[Perf][ContractDataProvider] computePrivateFunctionsTree (5 fns) ms=1100
[Perf][Kernel][prep] step=getFunctionMembershipWitness ms=1400

[Perf][ContractDataProvider] #getPrivateFunctionTreeForClassId cached=true classId=0x123...
[Perf][PrivateFunctionsTree] computePrivateFunctionLeaf ms=10
[Perf][PrivateFunctionsTree] getTree ms=0  ← cached!
[Perf][Kernel][prep] step=getFunctionMembershipWitness ms=15  ← fast!
```

**Bad Pattern** (no caching):

```
[Perf][ContractDataProvider] #getPrivateFunctionTreeForClassId cached=false classId=0x123...
[Perf][ContractDataProvider] getContractArtifact ms=150
[Perf][ContractDataProvider] PrivateFunctionsTree.create ms=1200
...

[Perf][ContractDataProvider] #getPrivateFunctionTreeForClassId cached=false classId=0x123...  ← same contract!
[Perf][ContractDataProvider] getContractArtifact ms=150  ← repeated work!
[Perf][ContractDataProvider] PrivateFunctionsTree.create ms=1200  ← repeated work!
```

---

## Likely Culprits for Missing 50s

### A. SchemaFix Overhead (10-20s)

- Global Zod prototype patching
- Recursive null cleaning on every parse
- Frequent try/catch overhead
- **Check**: `[Perf][SchemaFix] TOTAL overhead: Xms`

### B. pushTestData Serialization (5-10s)

- Serializing large kernel inputs for testing
- **Check**: `[Perf][Kernel][loop] pushTestData ms=X`
- **Expected**: Should be <100ms per call, but might be 1-2s if serializing huge objects

### C. Constructor Overhead (5-10s)

- Building large PrivateKernelData objects
- Copying/cloning witness data
- **Check**: `PrivateKernelData constructor ms=X` and
  `PrivateKernelXXXPrivateInputs constructor ms=X`

### D. Unlogged Async Gaps (10-20s)

- Event loop starvation
- Memory allocation/GC pauses
- React Native bridge overhead between calls
- **Check**: Gaps in timestamps between log lines

### E. DB/KV-Store Queuing (5-10s)

- Multiple async reads queued up
- Slow IndexedDB/AsyncStorage on mobile
- **Check**: `getContractArtifact ms=X` - should be <500ms, might be 1-5s

---

## Next Steps After Analysis

Once you identify the bottleneck:

1. **If SchemaFix > 10s**: Disable global patching in production, use targeted patches only
2. **If pushTestData > 5s**: Disable in production builds or make it async/non-blocking
3. **If tree construction > 5s per contract**: Optimize `computePrivateFunctionsTree` or pre-warm
   cache
4. **If DB reads > 1s**: Optimize KV-store or add in-memory caching layer
5. **If constructors > 5s**: Profile object creation, look for unnecessary cloning

---

## Files Modified

1. `packages/mobile/pxe/src/private_kernel/private_kernel_execution_prover.ts` - Main orchestration
   logging
2. `packages/mobile/pxe/src/storage/contract_data_provider/contract_data_provider.ts` - DB and tree
   caching
3. `packages/mobile/pxe/src/storage/contract_data_provider/private_functions_tree.ts` - Tree
   construction
4. `packages/mobile/wallet-mobile/src/patches/schemaFix.ts` - Schema validation metrics

---

## Running the Test

```bash
# 1. Rebuild TypeScript
cd packages/mobile/pxe && pnpm build
cd packages/mobile/simulator && pnpm build

# 2. Run your transaction
# (same one that took 68.5s)

# 3. Grep for performance logs
grep "\[Perf\]" logs.txt > perf_analysis.txt

# 4. Analyze the output
# Look for the patterns described above
```
