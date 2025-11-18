// ========== index.ts re-exports ==========
// File: storage/opsqlite/index.ts
import { type Logger, createLogger } from '@aztec/foundation/log';
import type { DataStoreConfig } from '../config.js';
import { initStoreForRollup } from '../utils.js';
import { OPSqliteKVStore } from './store.js';
import { OPSqliteAztecMap } from './map.js';
import { OPSqliteAztecMultiMap } from './multi_map.js';
import { OPSqliteAztecSet } from './set.js';
import { OPSqliteAztecArray } from './array.js';
import { OPSqliteAztecSingleton } from './singleton.js';

export {
  OPSqliteKVStore,
  OPSqliteAztecMap,
  OPSqliteAztecMultiMap,
  OPSqliteAztecSet,
  OPSqliteAztecArray,
  OPSqliteAztecSingleton,
};

/**
 * Create a new SQLite store for React Native using OP-SQLite.
 * This is compatible with PXE's store interface.
 *
 * @param name - The name of the database
 * @param schemaVersion - The schema version (unused in SQLite but kept for API compatibility)
 * @param config - DataStore configuration
 * @param log - Logger instance
 * @returns Promise<OPSqliteKVStore>
 */
export async function createStore(
  name: string,
  config: DataStoreConfig,
  log: Logger = createLogger('kv-store'),
): Promise<OPSqliteKVStore> {
  // console.log(`[createStore] 🚀 Starting store creation for: ${name}`)
  const dbName = config.dataDirectory ? `${config.dataDirectory}_${name}` : name;
  // console.log(`[createStore] 📝 Database name: ${dbName}`)

  log.info(
    config.dataDirectory ? `Creating ${name} SQLite store at ${dbName}` : `Creating ${name} ephemeral SQLite store`,
  );

  // console.log(`[createStore] 🔓 Calling OPSqliteKVStore.open()...`)
  const store = await OPSqliteKVStore.open({ name: dbName, performancePragmas: true });
  // console.log(`[createStore] ✅ OPSqliteKVStore.open() completed`)

  if (config.l1Contracts?.rollupAddress) {
    // console.log(
    ///  `[createStore] 🔄 Initializing store for rollup: ${config.l1Contracts.rollupAddress}`,
    // )
    const result = await initStoreForRollup(store, config.l1Contracts.rollupAddress, log);
    // console.log(`[createStore] ✅ Store initialized for rollup`)
    return result;
  }

  // console.log(`[createStore] ✅ Store creation complete (no rollup init)`)
  return store;
}

/**
 * Opens a temporary store for testing purposes.
 * @param ephemeral - true if the store should only exist in memory
 * @returns A new ephemeral store
 */
export function openTmpStore(ephemeral: boolean = true): Promise<OPSqliteKVStore> {
  const storeName = ephemeral ? `:memory:` : `tmp_${Date.now()}`;
  return OPSqliteKVStore.open({ name: storeName, performancePragmas: true });
}
