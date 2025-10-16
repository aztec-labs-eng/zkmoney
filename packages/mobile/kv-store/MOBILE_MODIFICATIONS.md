# KV Store

The Aztec KV store is an implementation of a durable key-value database with a pluggable backend.

This package exports a number of primitive data structures that can be used to build domain-specific
databases in each node component (e.g. a PXE database or an Archiver database). The data structures
supported:

- singleton - holds a single value. Great for when a value needs to be stored but it's not a
  collection (e.g. the latest block header or the length of an array)
- array - works like a normal in-memory JS array. It can't contain holes and it can be used as a
  stack (push-pop mechanics).
- map - a hashmap where keys can be numbers or strings
- multi-map - just like a map but each key holds multiple values. Can be used for indexing into
  other data structures

## SQLite backend (mobile)

- What it does: Implements `AztecAsyncKVStore` on top of SQLite, supporting `openMap`, `openSet`,
  `openArray`, `openMultiMap`, `openSingleton`, transactions, range queries, and dedup for multimap.
- Files:
  - `src/sqlite/store.ts` – implementation (currently in one file for speed; will be split into
    `map.ts`, `array.ts`, `set.ts`, `multi_map.ts`, `singleton.ts`, `store.ts`).
  - `src/sqlite/native.ts` – React Native entrypoint (uses `react-native-nitro-sqlite`).
  - `src/sqlite/node.ts` – Node test entrypoint (uses an in-memory shim based on `better-sqlite3`).
  - `src/sqlite/node-shim.ts` – shim for Node tests.

### Why single file now

- To get a working backend quickly and validate semantics against the shared test suites. We intend
  to split into per-container files (matching LMDB/IndexedDB layout) after functionality is locked
  in.

### Tests

- Test file: `src/sqlite/sqlite.test.ts` runs the shared async interface test suites against the
  SQLite backend.
- How to run (Node):
  - `pnpm -F @aztec/kv-store test:node`
  - Uses `@swc-node/register` and the Node shim; the DB is in-memory.

### Delete temp store files

- If any numeric-named files appear at the package root from earlier runs, delete them with:

```bash
cd packages/mobile/kv-store && find . -maxdepth 1 -type f -regex '.*/[0-9][0-9]*' -delete
```

### Package changes

- Added conditional exports:
  - `"./sqlite"`: resolves to `./sqlite/native` on React Native and `./sqlite/node` otherwise.
  - Also exposes explicit subpaths `"./sqlite/native"` and `"./sqlite/node"`.
- Added optional peers: `react-native-nitro-sqlite (>=9.1.0)`,
  `react-native-nitro-modules (>=0.27.2)`.
- Dev/test deps (Node only): `better-sqlite3`, `mock-require`, `@swc-node/register` and types.
