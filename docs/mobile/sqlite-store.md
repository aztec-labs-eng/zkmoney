---
title: aztec-sqlite-store
---
# aztec-sqlite-store

Standalone SQLite-based key-value store for Aztec PXE on React Native, implementing the
`AztecAsyncKVStore` interface.

---

## Overview

This is **not a fork** of `@aztec/kv-store`. It's a standalone package that implements the
`AztecAsyncKVStore` interface using OP-SQLite for React Native.

Upstream reference (interface/types): `aztec-packages/yarn-project/kv-store/src/interfaces/store.ts`

---

## Usage

```typescript
import { createStore } from "@obsidion/aztec-sqlite-store"
import { createLogger } from "@aztec/foundation/log"

const logger = createLogger("pxe:store:sqlite")
const store = await createStore("pxe_data", { dataDirectory: "testnet" }, logger)

// Pass to PXE creation options
const pxe = await createPXE(node, config, { store })
```

---

## API

### createStore

```typescript
async function createStore(
  name: string,
  config: DataStoreConfig,
  log?: Logger,
): Promise<OPSqliteKVStore>
```

### openTmpStore

```typescript
function openTmpStore(ephemeral: boolean = true): Promise<OPSqliteKVStore>
```

Opens a temporary store (in-memory when `ephemeral`, else a timestamped file store). Used for tests.

### initStoreForRollup

```typescript
function initStoreForRollup(
  store: OPSqliteKVStore,
  rollupAddress: EthAddress,
  logger?: Logger,
): Promise<OPSqliteKVStore>
```

Exported and used internally by `createStore` to initialize rollup-specific data.

### OPSqliteKVStore

```typescript
class OPSqliteKVStore implements AztecAsyncKVStore {
  static async open(options?: OpenOptions): Promise<OPSqliteKVStore>

  // Data structure factories
  openMap<K, V>(name: string): OPSqliteAztecMap<K, V>
  openMultiMap<K, V>(name: string): OPSqliteAztecMultiMap<K, V>
  openSet<K>(name: string): OPSqliteAztecSet<K>
  openArray<T>(name: string): OPSqliteAztecArray<T>
  openSingleton<T>(name: string): OPSqliteAztecSingleton<T>

  // Container access
  container(name: string): OPSqliteContainer

  // Store operations
  async clear(): Promise<void>
  async delete(): Promise<void>
  async estimateSize(): Promise<StoreSize>
  async close(): Promise<void>
}
```

### Data Structures

All data structures implement the corresponding interfaces from `@aztec/kv-store`:

- `OPSqliteAztecMap<K, V>` - Key-value map
- `OPSqliteAztecMultiMap<K, V>` - Key to multiple values
- `OPSqliteAztecSet<K>` - Unique key set
- `OPSqliteAztecArray<T>` - Ordered array
- `OPSqliteAztecSingleton<T>` - Single value storage

---

## Database Schema

Single table design for all data structures:

```sql
CREATE TABLE IF NOT EXISTS data (
  container TEXT NOT NULL,     -- Data structure name
  key       TEXT NOT NULL,     -- Primary key
  keyCount  INTEGER NOT NULL,  -- For multi-map ordering
  slot      TEXT NOT NULL,     -- Unique slot identifier
  value     BLOB,              -- Serialized value
  hash      TEXT NOT NULL,     -- For integrity checks
  PRIMARY KEY(container, slot)
) STRICT;

-- Indexes for efficient queries
CREATE INDEX IF NOT EXISTS by_container_key ON data(container, key);
CREATE INDEX IF NOT EXISTS by_container_key_hash ON data(container, key, hash);
CREATE INDEX IF NOT EXISTS by_container_slot_prefix ON data(container, slot);
```

---

## Performance Configuration

The store enables WAL mode and other performance pragmas by default:

```typescript
await db.execute("PRAGMA journal_mode=WAL;")
await db.execute("PRAGMA synchronous=NORMAL;")
await db.execute("PRAGMA foreign_keys=ON;")
await db.execute("PRAGMA temp_store=MEMORY;")
```

---

## Dependencies

- `@op-engineering/op-sqlite` - High-performance SQLite for React Native
- `@aztec/foundation` - For logging and types

---

## Storage Location

- **iOS**: App's Documents directory
- **Android**: App's internal storage (when implemented)

---

## File Structure

```
aztec-sqlite-store/
├── src/
│   ├── index.ts          # Package entry point, createStore function
│   ├── store.ts          # OPSqliteKVStore class
│   ├── config.ts         # DataStoreConfig type
│   ├── store-utils.ts    # Rollup initialization helpers
│   ├── map.ts            # OPSqliteAztecMap
│   ├── multi_map.ts      # OPSqliteAztecMultiMap
│   ├── set.ts            # OPSqliteAztecSet
│   ├── array.ts          # OPSqliteAztecArray
│   ├── singleton.ts      # OPSqliteAztecSingleton
│   ├── utils.ts          # Serialization helpers
└── package.json
```

---

## Reason this is a standalone package

This package is standalone rather than a fork because:

1. **Interface-based**: Implements `AztecAsyncKVStore` interface, doesn't modify upstream code
2. **Different backend**: Uses OP-SQLite instead of LMDB/IndexedDB
3. **Injection pattern**: Passed to PXE via options, not hardcoded
4. **No internal dependency**: Does not depend on `@aztec/kv-store` internals

---

## Known Limitations

- `openCounter()` not yet implemented (throws error)
- `transactionAsync()` currently executes callback without an actual SQLite transaction wrapper
- `backupTo()` not implemented
