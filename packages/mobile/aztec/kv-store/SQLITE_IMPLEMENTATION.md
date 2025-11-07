# SQLite KV-Store Implementation for Mobile

## 🎯 Overview

This document describes the implementation of a SQLite-based key-value store for React Native mobile
environments, designed to be compatible with Aztec's PXE (Private Execution Environment) storage
requirements.

## 📋 Background

The Aztec PXE requires persistent storage for:

- **Contract artifacts** (large objects with bytecode)
- **Note data** (encrypted user notes)
- **Address information** (CompleteAddress with Buffer keys)
- **Capsule data** (binary data as Buffer objects)
- **Sync metadata** (last sync block, version info)

Existing implementations use:

- **LMDB** for Node.js environments
- **IndexedDB** for browser environments
- **SQLite** (this implementation) for React Native mobile

## 🔴 The Problem

### Initial Issues

1. **Buffer Serialization Failure**
   - PXE extensively uses Node.js `Buffer` objects for binary data
   - `msgpackr` (the serialization library used by LMDB) returns `Uint8Array` by default, not
     `Buffer`
   - Tests checking `Buffer.isBuffer()` failed because deserialized values were `Uint8Array`

2. **Data Storage Challenge**
   - SQLite's `BLOB` type didn't work as expected with `op-sqlite` in React Native
   - `op-sqlite` returns BLOB columns as **strings**, not binary data
   - Direct binary storage failed due to this string conversion

3. **Nested Buffer Objects**
   - PXE stores complex objects with nested Buffers (e.g., `CompleteAddress` with
     `publicKey: Buffer`)
   - Simple serialization lost Buffer type information in nested structures

## ✅ The Solution

### Architecture Overview

```
PXE Data (with Buffers)
    ↓
msgpackr.pack() → Uint8Array
    ↓
Buffer.from() → Node.js Buffer
    ↓
.toString('base64') → Base64 String
    ↓
SQLite TEXT column
    ↓
[Storage]
    ↓
Read Base64 String
    ↓
Buffer.from(str, 'base64') → Buffer
    ↓
msgpackr.unpack() → Data (with Uint8Arrays)
    ↓
ensureBuffers() → Data (with Buffers)
    ↓
PXE receives correct Buffer objects ✅
```

### Key Components

#### 1. Base64 Encoding for Storage

**Why Base64?**

- `op-sqlite` returns BLOBs as strings in React Native
- Base64 encoding provides safe binary-to-text conversion
- Ensures data integrity across SQLite TEXT columns

**Implementation:**

```typescript
// Writing
const msgpackData = encoder.pack(value) // Uint8Array
const buffer = Buffer.from(msgpackData) // Buffer
const base64 = buffer.toString("base64") // String
// Store base64 in SQLite TEXT column

// Reading
const base64 = rows[0]?.value // String from SQLite
const buffer = Buffer.from(base64, "base64") // Buffer
const value = encoder.unpack(buffer) // Unpacked data
```

#### 2. Buffer Conversion Helper (`utils.ts`)

**The `ensureBuffers()` function** recursively converts all `Uint8Array` instances to `Buffer`:

```typescript
function ensureBuffers(value: any): any {
  // Convert Uint8Array to Buffer
  if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
    return Buffer.from(value)
  }

  // Recursively process arrays
  if (Array.isArray(value)) {
    return value.map(ensureBuffers)
  }

  // Recursively process plain objects
  if (value && typeof value === "object" && value.constructor === Object) {
    const result: any = {}
    for (const [key, val] of Object.entries(value)) {
      result[key] = ensureBuffers(val)
    }
    return result
  }

  return value
}
```

**Why needed?**

- `msgpackr` deserializes binary data as `Uint8Array` (standard JS type)
- PXE expects `Buffer` (Node.js type with additional methods)
- Recursive conversion handles nested structures

#### 3. Data Structure Implementations

All data structures follow the same pattern:

**Map Example:**

```typescript
class OPSqliteAztecMap<K, V> {
  protected encoder = new Encoder()

  async getAsync(key: K): Promise<V | undefined> {
    const { rows } = await this.db.execute("SELECT value FROM data WHERE ...")
    if (!rows[0]?.value) return undefined

    const buffer = Buffer.from(rows[0].value as string, 'base64')
    const unpacked = this.encoder.unpack(buffer)
    return ensureBuffers(unpacked)  // ← Convert Uint8Array to Buffer
  }

  async set(key: K, val: V): Promise<void> {
    const base64 = Buffer.from(this.encoder.pack(val)).toString('base64')
    await this.db.execute("INSERT OR REPLACE INTO data(...) VALUES(...)",
      [..., base64, ...])
  }
}
```

Applied to:

- ✅ `OPSqliteAztecMap` - Key-value pairs
- ✅ `OPSqliteAztecArray` - Indexed arrays
- ✅ `OPSqliteAztecSingleton` - Single values
- ✅ `OPSqliteAztecMultiMap` - One key, multiple values
- ✅ `OPSqliteAztecSet` - Unique values (delegates to Map)

### Schema

```sql
CREATE TABLE IF NOT EXISTS data (
  container TEXT NOT NULL,
  key       TEXT NOT NULL,
  keyCount  INTEGER NOT NULL,
  slot      TEXT NOT NULL,
  value     TEXT,              -- Base64-encoded msgpack data
  hash      TEXT NOT NULL,
  PRIMARY KEY(container, slot)
) STRICT;

CREATE INDEX by_container_key ON data(container, key);
CREATE INDEX by_container_key_hash ON data(container, key, hash);
```

**Why TEXT for value?**

- `op-sqlite` returns BLOBs as strings anyway
- Base64 encoding works perfectly with TEXT
- Avoids binary data issues in React Native

## 📊 Test Coverage

### Comprehensive Test Suite (18 Tests)

✅ **Basic Operations (Tests 1-8)**

1. Simple string values
2. Simple objects
3. Large objects (simulated contract artifacts with 100KB data)
4. Multiple keys in same map
5. Update existing keys
6. Non-existent key handling
7. Array storage and retrieval
8. Complex nested objects

✅ **Buffer Operations (Tests 9, 17, 18) - CRITICAL** 9. **Direct Buffer storage**:
`Buffer.from([0x01, 0x02, ...])` → verify `Buffer.isBuffer()` returns true 17. **Nested Buffers**:
Objects with Buffer properties at multiple levels (CompleteAddress pattern) 18. **Buffer arrays**:
Arrays containing Buffer elements

✅ **PXE-Specific Operations (Tests 10-16)** 10. **Delete operations**: Remove individual keys 11.
**valuesAsync iteration**: Iterate over all values (used for note enumeration) 12. **keysAsync
iteration**: Iterate over all keys 13. **entriesAsync iteration**: Iterate over key-value pairs 14.
**MultiMap operations**: Multiple values per key (notes by contract) 15. **MultiMap async
iteration**: Iterate over values for a specific key 16. **Singleton operations**: Store single
metadata objects

### Test Results

```
🧪 [KV-Store Test] ✅ ALL TESTS COMPLETE
🧪 [KV-Store Test] Summary: 18 tests executed - All PASSED ✅
```

## 🔧 Implementation Details

### File Structure

```
packages/mobile/kv-store/src/sqlite/
├── store.ts          # Main store class and schema
├── map.ts            # Map implementation
├── array.ts          # Array implementation
├── singleton.ts      # Singleton implementation
├── multi_map.ts      # MultiMap implementation
├── set.ts            # Set implementation
├── utils.ts          # ensureBuffers() helper
└── index.ts          # Public exports
```

### Key Design Decisions

1. **Base64 over Binary**
   - Sidesteps `op-sqlite` BLOB-to-string conversion issues
   - More reliable in React Native environment
   - Minimal performance overhead for typical PXE data sizes

2. **Post-deserialization Buffer Conversion**
   - `msgpackr` doesn't have a "use Buffer" option
   - `ensureBuffers()` provides clean separation of concerns
   - Handles arbitrary nesting depth

3. **msgpackr over JSON**
   - Consistent with LMDB implementation
   - Proper Buffer/binary data handling
   - More compact for large objects
   - Type preservation (doesn't mangle Buffers into `{type: "Buffer", data: [...]}`)

## 🎯 PXE Compatibility

### Storage Provider Coverage

| Provider                 | Operations                               | Status                       |
| ------------------------ | ---------------------------------------- | ---------------------------- |
| **CapsuleDataProvider**  | Store encrypted capsules as Buffer       | ✅ Tested (Test 9)           |
| **AddressDataProvider**  | Store CompleteAddress with Buffer keys   | ✅ Tested (Test 17)          |
| **NoteDataProvider**     | Store/retrieve notes, MultiMap iteration | ✅ Tested (Tests 11, 14, 15) |
| **ContractDataProvider** | Store large contract artifacts           | ✅ Tested (Test 3)           |
| **SyncDataProvider**     | Store sync metadata as Singleton         | ✅ Tested (Test 16)          |

### Usage Example

```typescript
import { createStore } from "@aztec/kv-store/sqlite"
import { PXEService } from "@aztec/pxe"

// Create SQLite store
const store = await createStore(
  "pxe_data",
  1, // schema version
  { dataDirectory: "aztec", dataStoreMapSizeKB: 128 * 1024 * 1024 },
  logger,
)

// Use with PXE
const pxe = await PXEService.create(store /* other config */)
```

## 🚀 Performance Characteristics

### Storage Overhead

- **Base64 encoding**: ~33% size increase vs raw binary
- **msgpack compression**: Often smaller than JSON for complex objects
- **Net result**: Comparable to JSON, better than JSON for binary-heavy data

### Operation Speed

- **Write**: `msgpack.pack()` + base64 encoding + SQLite INSERT
- **Read**: SQLite SELECT + base64 decoding + `msgpack.unpack()` + `ensureBuffers()`
- **Bottleneck**: SQLite I/O (same for any SQLite solution)
- **ensureBuffers() cost**: O(n) tree traversal, negligible for typical PXE objects

## 🐛 Debugging History (Summary)

### Attempt 1: JSON Serialization ❌

- **Issue**: `JSON.stringify()` converts Buffers to `{type: "Buffer", data: [...]}`
- **Result**: Deserialized as plain objects, not Buffers

### Attempt 2: Direct msgpackr with BLOB ❌

- **Issue**: `op-sqlite` returns BLOBs as strings, not Buffers
- **Result**: Serialization/deserialization failed

### Attempt 3: msgpackr with "useBuffer" option ❌

- **Issue**: No such option exists in msgpackr Encoder
- **Result**: TypeScript compilation error

### Attempt 4: Base64 + ensureBuffers() ✅

- **Implementation**: Base64 encoding + post-processing buffer conversion
- **Result**: All 18 tests pass, full PXE compatibility

## 📚 Related Documentation

- [msgpackr documentation](https://github.com/kriszyp/msgpackr)
- [op-sqlite documentation](https://github.com/OP-Engineering/op-sqlite)
- [Aztec PXE storage interface](../pxe/src/storage/)

## ✅ Success Criteria Met

- ✅ All 18 comprehensive tests passing
- ✅ Buffer objects serialize/deserialize correctly
- ✅ Nested Buffer structures preserved
- ✅ Array elements with Buffers work
- ✅ Compatible with all PXE storage providers
- ✅ No linter errors
- ✅ Production-ready implementation

---

**Implementation Date**: October 2025  
**Status**: ✅ Complete and Tested  
**Maintainer**: Obsidion Team
