# KV-Store Testing Plan

## 🎯 Objective

Test the SQLite kv-store implementation with msgpack serialization **before** initializing PXE to
ensure read/write operations work correctly.

## 🔧 Changes Made

### 1. Fixed Serialization Bug

**Problem:** We were serializing ALL parameters in SQL queries, breaking the INSERT operations.

**Solution:** Only serialize the `value` parameter at index 3:

```typescript
// SQL format: INSERT INTO kv_data(slot, container, key, VALUE, keyCount, hash)
//                                   0     1          2     3      4         5
//                                                         ↑
//                                                   Only serialize this!
```

### 2. Created Comprehensive Test Suite

**File:** `test-kv-store.ts`

**Tests:**

1. ✅ Simple string value
2. ✅ Simple object
3. ✅ Large object (simulated contract artifact ~100KB)
4. ✅ Multiple keys in same map
5. ✅ Update existing key
6. ✅ Non-existent key returns undefined
7. ✅ Array storage with push/at operations
8. ✅ Complex nested object (like contract instance)

### 3. Modified App.tsx

**Change:** Commented out PXE initialization and added kv-store test:

```typescript
useEffect(() => {
  const initPXE = async () => {
    // Run kv-store tests first
    const { testKVStore } = await import("./test-kv-store")
    await testKVStore()
    return // Exit early, skip PXE for now

    // ... PXE initialization code (commented out)
  }
  initPXE()
}, [currentNetwork])
```

## 🚀 How to Test

1. **Build kv-store:**

   ```bash
   cd packages/mobile/kv-store
   pnpm build
   ```

2. **Run iOS app:**

   ```bash
   cd packages/mobile/wallet-mobile
   pnpm ios
   ```

3. **Check logs for test results:**
   - Look for `🧪 [KV-Store Test]` messages
   - Each test should show `✅ PASS` or `❌ FAIL`
   - Verify `rowsAffected > 0` for INSERT operations (no more `⚠️ Operation had 0 rowsAffected`)

## ✅ Expected Results

### Success Indicators:

- ✅ All 8 tests pass
- ✅ No `⚠️ Operation had 0 rowsAffected` warnings
- ✅ `[SQLite:exec] 🔄 Serialized value parameter at index 3` appears for INSERT operations
- ✅ Data persists correctly (write then read returns same data)
- ✅ Large objects (>1MB) are handled correctly

### Failure Indicators:

- ❌ Tests fail with `NULL row` or `undefined` results
- ❌ `rowsAffected = 0` warnings still appear
- ❌ Serialization errors in logs
- ❌ Data doesn't persist across operations

## 🔍 What to Look For

### Good Logs:

```
🧪 [KV-Store Test] Starting comprehensive kv-store test...
🧪 [KV-Store Test] ✅ Store created
[SQLite:exec] INSERT OR REPLACE INTO kv_data(slot, container, key, value
[SQLite:exec] 🔄 Serialized value parameter at index 3
[SQLite:exec] ✅
🧪 [KV-Store Test] String test: ✅ PASS
🧪 [KV-Store Test] Object test: ✅ PASS
...
🧪 [KV-Store Test] ✅ ALL TESTS COMPLETE
```

### Bad Logs:

```
[SQLite:exec] ⚠️ Operation had 0 rowsAffected  // ❌ Still broken!
[SQLite:get] NULL row  // ❌ Data not persisting!
🧪 [KV-Store Test] String test: ❌ FAIL  // ❌ Test failed!
```

## 📝 Next Steps

### If Tests Pass:

1. ✅ Remove the test code from `App.tsx`
2. ✅ Uncomment PXE initialization
3. ✅ Test full PXE functionality with contract registration
4. ✅ Verify data persists across app restarts

### If Tests Fail:

1. ❌ Check logs for specific failure point
2. ❌ Verify msgpack serialization is working
3. ❌ Check if OP-SQLite is returning correct result structure
4. ❌ Add more debugging to `store.ts` adapter

## 🎓 Key Learnings

1. **Parameter Position Matters:** SQLite uses positional parameters, so we must serialize only the
   value parameter, not all parameters.

2. **BLOB vs Object:** SQLite BLOB fields require binary data (Buffer), not JavaScript objects.
   Msgpack handles this conversion.

3. **Test Before Integration:** Testing the kv-store in isolation helps identify issues before they
   cascade into PXE/contract registration failures.

4. **Logging is Critical:** Detailed logging at each step (exec, get, all) helps trace data flow and
   identify where things break.

## 🔗 Related Files

- `packages/mobile/kv-store/src/sqlite/store.ts` - Main store implementation
- `packages/mobile/kv-store/OPSQLITE_FIX.md` - Detailed fix documentation
- `packages/mobile/kv-store/SQLITE_SERIALIZATION_SUMMARY.md` - Architecture overview
- `packages/mobile/wallet-mobile/test-kv-store.ts` - Test suite
- `packages/mobile/wallet-mobile/App.tsx` - App entry point with test integration
