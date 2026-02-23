/**
 * @obsidion/aztec-sqlite-store
 *
 * SQLite-based KV store for Aztec PXE on React Native.
 * Uses OP-SQLite for efficient native SQLite access.
 */
import { type Logger, createLogger } from '@aztec/foundation/log';

import type { DataStoreConfig } from './config.js';
import { initStoreForRollup } from './store-utils.js';
import { OPSqliteKVStore } from './store.js';

// Re-export types and classes
export { OPSqliteKVStore, type OpenOptions, type StoredRow, OPSqliteContainer } from './store.js';
export { OPSqliteAztecMap } from './map.js';
export { OPSqliteAztecMultiMap } from './multi_map.js';
export { OPSqliteAztecSet } from './set.js';
export { OPSqliteAztecArray } from './array.js';
export { OPSqliteAztecSingleton } from './singleton.js';
export type { DataStoreConfig } from './config.js';
export { initStoreForRollup } from './store-utils.js';

// Re-export interfaces from upstream @aztec/kv-store
export type {
  AztecAsyncArray,
  AztecAsyncCounter,
  AztecAsyncKVStore,
  AztecAsyncMap,
  AztecAsyncMultiMap,
  AztecAsyncSet,
  AztecAsyncSingleton,
  CustomRange,
  Range,
  StoreSize,
} from '@aztec/kv-store/interfaces';

/**
 * Create a new SQLite store for React Native using OP-SQLite.
 * This is compatible with PXE's store interface.
 *
 * @param name - The name of the database
 * @param config - DataStore configuration
 * @param log - Logger instance
 * @returns Promise<OPSqliteKVStore>
 */
export async function createStore(
  name: string,
  config: DataStoreConfig,
  log: Logger = createLogger('kv-store'),
): Promise<OPSqliteKVStore> {
  const dbName = config.dataDirectory ? `${config.dataDirectory}_${name}` : name;

  log.info(
    config.dataDirectory ? `Creating ${name} SQLite store at ${dbName}` : `Creating ${name} ephemeral SQLite store`,
  );

  const store = await OPSqliteKVStore.open({ name: dbName, performancePragmas: true });

  if (config.l1Contracts?.rollupAddress) {
    const result = await initStoreForRollup(store, config.l1Contracts.rollupAddress, log);
    return result;
  }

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
