# Token Contract Loop Investigation - Deep Dive Logging

**Date**: October 29, 2025  
**Goal**: Find the missing 9.5 seconds in Token contract loop (Loop 5)

---

## Current State

**Loop 5 (Token contract - 24 functions)**:

```
Total time: 10,007ms
Accounted:
  - getFunctionMembershipWitness: 450ms (4.5%)
  - generateInnerOutput: 339ms (3.4%)
Missing: ~9,200ms (92%)
```

---

## New Logging Added

### 1. **Detailed `createPrivateCallData` Breakdown**

Every single operation is now timed:

```
[Perf][Kernel][prep] step=vkAsFieldsMegaHonk ms=X
[Perf][Kernel][prep] step=VerificationKeyAsFields.fromKey ms=X  ← NEW
[Perf][Kernel][prep] step=getContractAddressPreimage ms=X
[Perf][Kernel][prep] step=getFunctionMembershipWitness ms=X
[Perf][Kernel][prep] step=getContractClassIdPreimage ms=X  ← NEW
[Perf][Kernel][prep] step=computeContractAddressFromInstance ms=X  ← NEW
[Perf][Kernel][prep] step=getProtocolContractLeafAndMembershipWitness ms=X
[Perf][Kernel][prep] step=getUpdatedClassIdHints ms=X  ← NEW
[Perf][Kernel][prep] step=PrivateVerificationKeyHints.from ms=X  ← NEW
[Perf][Kernel][prep] step=PrivateCallData.from ms=X  ← NEW
[Perf][Kernel][prep] step=TOTAL_object_construction ms=X  ← NEW
[Perf][Kernel][prep] TOTAL createPrivateCallData ms=X
```

### 2. **Gap Detection**

Added timing to detect async gaps:

```
[Perf][Kernel][loop] Gap after createPrivateCallData ms=X  ← NEW
```

This will reveal if there's a large delay between `createPrivateCallData` finishing and the kernel
execution starting.

---

## What to Look For

### Scenario A: Object Construction is Slow

If you see:

```
[Perf][Kernel][prep] step=PrivateVerificationKeyHints.from ms=5000
[Perf][Kernel][prep] step=PrivateCallData.from ms=3000
[Perf][Kernel][prep] step=TOTAL_object_construction ms=8000
```

**Diagnosis**: Large object construction/cloning overhead  
**Cause**: Token contract has 24 functions, large artifact (17.5MB)  
**Solution**: Optimize object creation, reduce cloning

### Scenario B: Async Gaps

If you see:

```
[Perf][Kernel][prep] TOTAL createPrivateCallData ms=500
[Perf][Kernel][loop] Gap after createPrivateCallData ms=8000  ← BIG GAP!
```

**Diagnosis**: Event loop starvation or GC pause  
**Cause**: React Native JS thread blocked, memory pressure  
**Solution**: Yield to event loop, optimize memory usage

### Scenario C: Hidden Oracle Calls

If you see:

```
[Perf][Kernel][prep] step=getContractClassIdPreimage ms=4000
[Perf][Kernel][prep] step=computeContractAddressFromInstance ms=3000
[Perf][Kernel][prep] step=getUpdatedClassIdHints ms=2000
```

**Diagnosis**: Expensive oracle operations  
**Cause**: DB reads, cryptographic operations, tree lookups  
**Solution**: Cache these results, optimize oracle implementation

### Scenario D: VK Processing

If you see:

```
[Perf][Kernel][prep] step=vkAsFieldsMegaHonk ms=3000
[Perf][Kernel][prep] step=VerificationKeyAsFields.fromKey ms=4000
```

**Diagnosis**: Verification key processing is slow  
**Cause**: Large VK for Token contract, field arithmetic  
**Solution**: Cache VK conversions, optimize field operations

---

## Expected Breakdown (Hypothesis)

Based on the 10,007ms total for Token contract loop:

```
Component                                  Expected    %
─────────────────────────────────────────────────────────
vkAsFieldsMegaHonk                         50-100ms    1%
VerificationKeyAsFields.fromKey            100-200ms   2%
getContractAddressPreimage                 10-50ms     0.5%
getFunctionMembershipWitness               450ms       4.5%
getContractClassIdPreimage                 50-100ms    1%
computeContractAddressFromInstance         100-300ms   2%
getProtocolContractLeafAndMembershipWitness 10-50ms    0.5%
getUpdatedClassIdHints                     50-200ms    1.5%
PrivateVerificationKeyHints.from           ???         ???
PrivateCallData.from                       ???         ???
Gap after createPrivateCallData            ???         ???
generateInnerOutput                        339ms       3.4%
─────────────────────────────────────────────────────────
TOTAL                                      10,007ms    100%
```

**The question marks are where the 9s is hiding!**

---

## Comparison: Token vs Smaller Contracts

### Token Contract (Loop 5)

- Size: 17.5MB
- Functions: 24
- Time: 10,007ms
- Per-function: 417ms

### Dripper Contract (Loop 4)

- Size: 1.5MB
- Functions: 1
- Time: 2,199ms
- Per-function: 2,199ms (but only 1 function)

### ObsidionAccount (Loop 1)

- Size: 4.4MB
- Functions: 7
- Time: 3,010ms
- Per-function: 430ms

**Observation**: Token is not proportionally slower per-function, but the absolute time is 3-4x
higher due to size and function count.

---

## Analysis Steps

### 1. Run Transaction with New Logs

```bash
cd packages/mobile/pxe && pnpm build
cd packages/mobile/simulator && pnpm build
cd packages/mobile/wallet-mobile

# Run transaction
# Capture logs
```

### 2. Extract Token Contract Loop Logs

```bash
grep "Loop iteration start, stack size=1" -A 100 logs.txt | grep "Loop 5" -A 100 > token_loop.txt
```

Or manually find the 5th loop iteration and extract all `[Perf]` logs.

### 3. Calculate Accounted Time

Sum up all the new timing logs:

```javascript
const vkMegaHonk = /* step=vkAsFieldsMegaHonk ms=X */
const vkFromKey = /* step=VerificationKeyAsFields.fromKey ms=X */
const addressPreimage = /* step=getContractAddressPreimage ms=X */
const membershipWitness = /* step=getFunctionMembershipWitness ms=X */
const classIdPreimage = /* step=getContractClassIdPreimage ms=X */
const computeAddress = /* step=computeContractAddressFromInstance ms=X */
const protocolLeaf = /* step=getProtocolContractLeafAndMembershipWitness ms=X */
const updatedHints = /* step=getUpdatedClassIdHints ms=X */
const vkHints = /* step=PrivateVerificationKeyHints.from ms=X */
const callData = /* step=PrivateCallData.from ms=X */
const gap = /* Gap after createPrivateCallData ms=X */
const generateOutput = /* generateInnerOutput ms=X */

const totalAccounted = vkMegaHonk + vkFromKey + addressPreimage + membershipWitness +
                       classIdPreimage + computeAddress + protocolLeaf + updatedHints +
                       vkHints + callData + gap + generateOutput

const totalMeasured = 10007 // from logs
const missing = totalMeasured - totalAccounted

console.log(`Accounted: ${totalAccounted}ms`)
console.log(`Missing: ${missing}ms`)
```

### 4. Identify the Culprit

Look for:

- Any single operation >2,000ms → Major bottleneck
- Gap >5,000ms → Event loop issue
- Object construction >3,000ms → Memory/cloning issue
- Multiple operations >500ms → Cumulative overhead

---

## Likely Culprits (Ranked)

### 1. **PrivateCallData.from / PrivateVerificationKeyHints.from** (60% probability)

**Why**: These construct large objects from the Token contract's data

- 24 functions worth of data
- 17.5MB artifact
- Lots of field element conversions
- Deep object cloning

**Expected**: 5-7 seconds

### 2. **Event Loop Gap** (20% probability)

**Why**: Large object allocation might trigger GC or block event loop

- React Native JS thread starvation
- Memory pressure from 17.5MB artifact
- Async operation queuing

**Expected**: 2-3 seconds

### 3. **Hidden Oracle Calls** (15% probability)

**Why**: Some oracle methods might do more work than expected

- `getContractClassIdPreimage` might involve crypto
- `computeContractAddressFromInstance` might be slow
- `getUpdatedClassIdHints` might query DB

**Expected**: 1-2 seconds

### 4. **VK Processing** (5% probability)

**Why**: Token contract VK might be unusually large

- More functions = larger VK
- Field arithmetic overhead

**Expected**: 0.5-1 second

---

## Next Steps After Identification

### If Object Construction is Slow (>5s)

**Options**:

1. Lazy construction - only build what's needed
2. Reduce cloning - use references where possible
3. Optimize `from()` methods - profile and optimize hot paths
4. Pre-compute and cache - build once, reuse

### If Event Loop Gap is Large (>3s)

**Options**:

1. Yield to event loop between operations
2. Break large operations into chunks
3. Use `setImmediate()` or `setTimeout(0)` strategically
4. Optimize memory usage to reduce GC pressure

### If Oracle Calls are Slow (>2s)

**Options**:

1. Cache oracle results within transaction
2. Batch oracle calls
3. Optimize oracle implementation
4. Pre-fetch data in parallel

### If VK Processing is Slow (>1s)

**Options**:

1. Cache VK conversions
2. Optimize field arithmetic
3. Use native implementations where possible

---

## Success Criteria

After this investigation, we should:

✅ Account for all 10 seconds with <500ms margin  
✅ Identify the single largest bottleneck (>3s)  
✅ Have a clear optimization path  
✅ Understand if it's fixable or inherent to large contracts

**Target**: Reduce Token loop from 10s to <5s (50% improvement)
