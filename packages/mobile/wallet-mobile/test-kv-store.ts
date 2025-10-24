/**
 * Comprehensive test for kv-store with msgpack serialization
 * Tests the actual AztecSQLiteStore implementation
 */

import { open } from "@op-engineering/op-sqlite"
import { initializeSQLiteNative, createStore } from "@aztec/kv-store/sqlite"
import { createLogger } from "@aztec/foundation/log"

// Guard to prevent test from running multiple times
let testHasRun = false

export async function testKVStore() {
  if (testHasRun) {
    console.log("🧪 [KV-Store Test] ⚠️ Test already run, skipping duplicate execution")
    return
  }
  testHasRun = true

  console.log("🧪 [KV-Store Test] Starting comprehensive kv-store test...")

  try {
    // SQLite is already initialized in App.tsx, don't re-initialize
    // initializeSQLiteNative(open) // REMOVED - causes issues

    // Create a test store with unique name to avoid connection conflicts
    console.log("🧪 [KV-Store Test] Creating test store...")
    const logger = createLogger("test:kv-store")
    const uniqueName = `test_kv_store_${Date.now()}`
    const store = await createStore(
      uniqueName,
      1, // schema version
      { dataDirectory: "test", dataStoreMapSizeKB: 128 * 1024 * 1024 },
      logger,
    )
    console.log("🧪 [KV-Store Test] ✅ Store created")

    // Test 1: Simple string value
    console.log("\n🧪 [KV-Store Test] Test 1: Simple string value")
    const map1 = store.openMap("test_strings")
    await map1.set("key1", "value1")
    const result1 = await map1.getAsync("key1")
    console.log("🧪 [KV-Store Test] String test:", result1 === "value1" ? "✅ PASS" : "❌ FAIL")
    console.log("🧪 [KV-Store Test] Expected: 'value1', Got:", result1)

    // Test 2: Simple object
    console.log("\n🧪 [KV-Store Test] Test 2: Simple object")
    const map2 = store.openMap("test_objects")
    const testObj = { name: "test", value: 123, nested: { foo: "bar" } }
    await map2.set("obj1", testObj)
    const result2 = await map2.getAsync("obj1")
    console.log(
      "🧪 [KV-Store Test] Object test:",
      JSON.stringify(result2) === JSON.stringify(testObj) ? "✅ PASS" : "❌ FAIL",
    )
    console.log("🧪 [KV-Store Test] Expected:", JSON.stringify(testObj))
    console.log("🧪 [KV-Store Test] Got:", JSON.stringify(result2))

    // Test 3: Large object (simulate contract artifact)
    console.log("\n🧪 [KV-Store Test] Test 3: Large object (simulated contract artifact)")
    const map3 = store.openMap("test_large_objects")
    const largeObj = {
      name: "TestContract",
      functions: Array.from({ length: 100 }, (_, i) => ({
        name: `function${i}`,
        parameters: Array.from({ length: 5 }, (_, j) => ({ name: `param${j}`, type: "Field" })),
        returnType: "void",
      })),
      bytecode: new Uint8Array(1024 * 100), // 100KB of data
    }
    await map3.set("large1", largeObj)
    const result3 = await map3.getAsync("large1")
    console.log(
      "🧪 [KV-Store Test] Large object test:",
      result3 !== undefined ? "✅ PASS" : "❌ FAIL",
    )
    console.log("🧪 [KV-Store Test] Large object name:", result3?.name)
    console.log("🧪 [KV-Store Test] Large object functions count:", result3?.functions?.length)

    // Test 4: Multiple keys in same map
    console.log("\n🧪 [KV-Store Test] Test 4: Multiple keys in same map")
    const map4 = store.openMap("test_multiple")
    await map4.set("key1", { id: 1 })
    await map4.set("key2", { id: 2 })
    await map4.set("key3", { id: 3 })
    const result4a = await map4.getAsync("key1")
    const result4b = await map4.getAsync("key2")
    const result4c = await map4.getAsync("key3")
    const allPresent = result4a?.id === 1 && result4b?.id === 2 && result4c?.id === 3
    console.log("🧪 [KV-Store Test] Multiple keys test:", allPresent ? "✅ PASS" : "❌ FAIL")
    console.log(
      "🧪 [KV-Store Test] key1:",
      result4a?.id,
      "key2:",
      result4b?.id,
      "key3:",
      result4c?.id,
    )

    // Test 5: Update existing key
    console.log("\n🧪 [KV-Store Test] Test 5: Update existing key")
    const map5 = store.openMap("test_update")
    await map5.set("update_key", { version: 1 })
    const before = await map5.getAsync("update_key")
    await map5.set("update_key", { version: 2 })
    const after = await map5.getAsync("update_key")
    console.log(
      "🧪 [KV-Store Test] Update test:",
      before?.version === 1 && after?.version === 2 ? "✅ PASS" : "❌ FAIL",
    )
    console.log("🧪 [KV-Store Test] Before:", before?.version, "After:", after?.version)

    // Test 6: Check non-existent key
    console.log("\n🧪 [KV-Store Test] Test 6: Non-existent key")
    const map6 = store.openMap("test_nonexistent")
    const result6 = await map6.getAsync("does_not_exist")
    console.log(
      "🧪 [KV-Store Test] Non-existent key test:",
      result6 === undefined ? "✅ PASS" : "❌ FAIL",
    )
    console.log("🧪 [KV-Store Test] Expected: undefined, Got:", result6)

    // Test 7: Array storage
    console.log("\n🧪 [KV-Store Test] Test 7: Array storage")
    const array1 = store.openArray("test_array")
    await array1.push({ item: 1 })
    await array1.push({ item: 2 })
    await array1.push({ item: 3 })
    const arrayLength = await array1.lengthAsync()
    const arrayItems = []
    for (let i = 0; i < arrayLength; i++) {
      const item = await array1.atAsync(i)
      arrayItems.push(item)
    }
    console.log("🧪 [KV-Store Test] Array test:", arrayLength === 3 ? "✅ PASS" : "❌ FAIL")
    console.log("🧪 [KV-Store Test] Array length:", arrayLength)
    // console.log("🧪 [KV-Store Test] Array items:", JSON.stringify(arrayItems))

    // Test 8: Complex nested object (like contract instance)
    console.log("\n🧪 [KV-Store Test] Test 8: Complex nested object")
    const map8 = store.openMap("test_complex")
    const complexObj = {
      address: "0x1234567890abcdef",
      contractClassId: "0xabcdef1234567890",
      initializationHash: "0x9876543210fedcba",
      publicKeys: {
        masterNullifierPublicKey: { x: "0x111", y: "0x222" },
        masterIncomingViewingPublicKey: { x: "0x333", y: "0x444" },
      },
      salt: "0xsalt123",
      deployer: "0xdeployer456",
      version: 1,
    }
    await map8.set("complex1", complexObj)
    const result8 = await map8.getAsync("complex1")
    const complexMatch = JSON.stringify(result8) === JSON.stringify(complexObj)
    console.log("🧪 [KV-Store Test] Complex object test:", complexMatch ? "✅ PASS" : "❌ FAIL")
    console.log("🧪 [KV-Store Test] Complex object address:", result8?.address)
    console.log(
      "🧪 [KV-Store Test] Complex object publicKeys:",
      JSON.stringify(result8?.publicKeys),
    )

    // Test 9: CRITICAL - Real Buffer storage/retrieval (PXE uses this extensively)
    console.log("\n🧪 [KV-Store Test] Test 9: Buffer storage (CRITICAL for PXE)")
    const bufferMap = store.openMap("test_buffers")
    const testBuffer = Buffer.from([0x01, 0x02, 0x03, 0xff, 0xfe, 0xab, 0xcd])
    await bufferMap.set("buffer1", testBuffer)
    const retrievedBuffer = await bufferMap.getAsync("buffer1")
    const isBuffer = Buffer.isBuffer(retrievedBuffer)
    const buffersMatch = isBuffer && Buffer.compare(testBuffer, retrievedBuffer) === 0
    console.log("🧪 [KV-Store Test] Buffer test:", buffersMatch ? "✅ PASS" : "❌ FAIL")
    console.log("🧪 [KV-Store Test] Is Buffer:", isBuffer, "Match:", buffersMatch)
    if (buffersMatch) {
      console.log("🧪 [KV-Store Test] Buffer content verified:", retrievedBuffer.toString("hex"))
    }

    // Test 10: Delete operations (used frequently by PXE)
    console.log("\n🧪 [KV-Store Test] Test 10: Delete operations")
    const deleteMap = store.openMap("test_delete")
    await deleteMap.set("key1", "value1")
    await deleteMap.set("key2", "value2")
    const beforeDelete = await deleteMap.getAsync("key1")
    await deleteMap.delete("key1")
    const afterDelete = await deleteMap.getAsync("key1")
    const key2Still = await deleteMap.getAsync("key2")
    const deleteWorks =
      beforeDelete === "value1" && afterDelete === undefined && key2Still === "value2"
    console.log("🧪 [KV-Store Test] Delete test:", deleteWorks ? "✅ PASS" : "❌ FAIL")
    console.log(
      "🧪 [KV-Store Test] Before:",
      beforeDelete,
      "After:",
      afterDelete,
      "Key2 still exists:",
      key2Still,
    )

    // Test 11: valuesAsync iteration (PXE uses this for note enumeration)
    console.log("\n🧪 [KV-Store Test] Test 11: valuesAsync iteration")
    const iterMap = store.openMap("test_iteration")
    await iterMap.set("k1", { id: 1, name: "first" })
    await iterMap.set("k2", { id: 2, name: "second" })
    await iterMap.set("k3", { id: 3, name: "third" })
    const values = []
    for await (const value of iterMap.valuesAsync()) {
      values.push(value)
    }
    const valuesCorrect = values.length === 3 && values.every((v) => v.id && v.name)
    console.log("🧪 [KV-Store Test] valuesAsync test:", valuesCorrect ? "✅ PASS" : "❌ FAIL")
    console.log("🧪 [KV-Store Test] Values count:", values.length)

    // Test 12: keysAsync iteration
    console.log("\n🧪 [KV-Store Test] Test 12: keysAsync iteration")
    const keys = []
    for await (const key of iterMap.keysAsync()) {
      keys.push(key)
    }
    const keysCorrect =
      keys.length === 3 && keys.includes("k1") && keys.includes("k2") && keys.includes("k3")
    console.log("🧪 [KV-Store Test] keysAsync test:", keysCorrect ? "✅ PASS" : "❌ FAIL")
    console.log("🧪 [KV-Store Test] Keys:", keys.join(", "))

    // Test 13: entriesAsync iteration
    console.log("\n🧪 [KV-Store Test] Test 13: entriesAsync iteration")
    const entries = []
    for await (const [k, v] of iterMap.entriesAsync()) {
      entries.push([k, v])
    }
    const entriesCorrect = entries.length === 3 && entries.every(([k, v]) => k && v.id)
    console.log("🧪 [KV-Store Test] entriesAsync test:", entriesCorrect ? "✅ PASS" : "❌ FAIL")
    console.log("🧪 [KV-Store Test] Entries count:", entries.length)

    // Test 14: MultiMap operations (PXE uses for nullifiers, notes by contract, etc.)
    console.log("\n🧪 [KV-Store Test] Test 14: MultiMap operations")
    const multiMap = store.openMultiMap("test_multimap")
    await multiMap.set("contract1", "note1")
    await multiMap.set("contract1", "note2")
    await multiMap.set("contract1", "note3")
    await multiMap.set("contract2", "noteA")
    const contract1Notes = await multiMap.getAll("contract1")
    const contract2Notes = await multiMap.getAll("contract2")
    const multiMapWorks = contract1Notes.length === 3 && contract2Notes.length === 1
    console.log("🧪 [KV-Store Test] MultiMap test:", multiMapWorks ? "✅ PASS" : "❌ FAIL")
    console.log(
      "🧪 [KV-Store Test] Contract1 notes:",
      contract1Notes.length,
      "Contract2 notes:",
      contract2Notes.length,
    )

    // Test 15: MultiMap getValuesAsync
    console.log("\n🧪 [KV-Store Test] Test 15: MultiMap getValuesAsync")
    const valuesFromMultiMap = []
    for await (const value of multiMap.getValuesAsync("contract1")) {
      valuesFromMultiMap.push(value)
    }
    const multiMapIterWorks = valuesFromMultiMap.length === 3
    console.log(
      "🧪 [KV-Store Test] MultiMap valuesAsync test:",
      multiMapIterWorks ? "✅ PASS" : "❌ FAIL",
    )
    console.log("🧪 [KV-Store Test] Values from iteration:", valuesFromMultiMap.length)

    // Test 16: Singleton operations (PXE uses for metadata)
    console.log("\n🧪 [KV-Store Test] Test 16: Singleton operations")
    const singleton = store.openSingleton("test_singleton")
    await singleton.set({ lastSyncBlock: 12345, version: "1.0.0" })
    const singletonValue = await singleton.getAsync()
    const singletonWorks =
      singletonValue?.lastSyncBlock === 12345 && singletonValue?.version === "1.0.0"
    console.log("🧪 [KV-Store Test] Singleton test:", singletonWorks ? "✅ PASS" : "❌ FAIL")
    console.log("🧪 [KV-Store Test] Singleton value:", JSON.stringify(singletonValue))

    // Test 17: Buffer in nested objects (CompleteAddress pattern from PXE)
    console.log("\n🧪 [KV-Store Test] Test 17: Buffer in nested objects (CompleteAddress pattern)")
    const addressMap = store.openMap("test_addresses")
    const completeAddress = {
      address: "0x1234567890abcdef",
      publicKey: Buffer.from([0x01, 0x02, 0x03, 0x04]),
      partialKey: Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]),
      metadata: {
        version: 1,
        salt: Buffer.from([0xff, 0xee]),
      },
    }
    await addressMap.set("addr1", completeAddress)
    const retrievedAddress = await addressMap.getAsync("addr1")
    const addressBuffersCorrect =
      Buffer.isBuffer(retrievedAddress?.publicKey) &&
      Buffer.isBuffer(retrievedAddress?.partialKey) &&
      Buffer.isBuffer(retrievedAddress?.metadata?.salt) &&
      Buffer.compare(completeAddress.publicKey, retrievedAddress.publicKey) === 0
    console.log(
      "🧪 [KV-Store Test] Nested Buffer test:",
      addressBuffersCorrect ? "✅ PASS" : "❌ FAIL",
    )
    console.log("🧪 [KV-Store Test] All nested Buffers preserved:", addressBuffersCorrect)

    // Test 18: Array with Buffer elements
    console.log("\n🧪 [KV-Store Test] Test 18: Array with Buffer elements")
    const bufferArray = store.openArray("test_buffer_array")
    await bufferArray.push(Buffer.from([0x01, 0x02]))
    await bufferArray.push(Buffer.from([0x03, 0x04]))
    await bufferArray.push(Buffer.from([0x05, 0x06]))
    const elem0 = await bufferArray.atAsync(0)
    const elem1 = await bufferArray.atAsync(1)
    const arrayBuffersCorrect =
      Buffer.isBuffer(elem0) && Buffer.isBuffer(elem1) && elem0[0] === 0x01 && elem1[0] === 0x03
    console.log(
      "🧪 [KV-Store Test] Buffer array test:",
      arrayBuffersCorrect ? "✅ PASS" : "❌ FAIL",
    )
    console.log("🧪 [KV-Store Test] Array Buffers preserved:", arrayBuffersCorrect)

    console.log("\n🧪 [KV-Store Test] ✅ ALL TESTS COMPLETE")
    console.log(
      "🧪 [KV-Store Test] Summary: 18 tests executed - check logs above for individual results",
    )
  } catch (error) {
    console.error("🧪 [KV-Store Test] ❌ FATAL ERROR:", error)
    console.error("🧪 [KV-Store Test] Error stack:", error.stack)
  }
}
