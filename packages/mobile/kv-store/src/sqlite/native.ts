import type { Logger } from "@aztec/foundation/log"
import type { DataStoreConfig } from "../config.js"

import { AztecSQLiteStore } from "./store.js"

// Type definition for the open function from @op-engineering/op-sqlite
type OPSQLiteOpen = (options: { name: string; location?: string }) => any

// Store the injected open function
let injectedOpenFn: OPSQLiteOpen | null = null

/**
 * Initialize the SQLite native module.
 * This MUST be called from app code (not library code) to ensure React Native bridge is ready.
 *
 * @example
 * ```typescript
 * import { open } from "@op-engineering/op-sqlite"
 * import { initializeSQLiteNative } from "@aztec/kv-store/sqlite"
 *
 * // In your App.tsx or main entry point:
 * initializeSQLiteNative(open)
 * ```
 */
export function initializeSQLiteNative(openFn: OPSQLiteOpen) {
  injectedOpenFn = openFn
}

function getOpenFn(): OPSQLiteOpen {
  if (!injectedOpenFn) {
    throw new Error(
      "SQLite native module not initialized. " +
        "Call initializeSQLiteNative(open) in your app's entry point before using kv-store.",
    )
  }
  return injectedOpenFn
}

/**
 * Create a new SQLite store for React Native.
 * This is compatible with PXE's store interface.
 *
 * @param name - The name of the database
 * @param schemaVersion - The schema version (unused in SQLite but kept for API compatibility)
 * @param config - DataStore configuration (unused in RN but kept for API compatibility)
 * @param log - Logger instance
 * @returns Promise<AztecSQLiteStore>
 */
export async function createStore(
  name: string,
  schemaVersion: number,
  config: DataStoreConfig,
  log: Logger,
): Promise<AztecSQLiteStore> {
  const open = getOpenFn()
  // In React Native, we use the network name as the database name
  // schemaVersion and config are kept for API compatibility but not used
  const dbName = config.dataDirectory ? `${config.dataDirectory}_${name}` : name

  // OP-SQLite adapter: wrap open() to match expected signature
  const opSqliteAdapter = (name: string) => open({ name })

  return AztecSQLiteStore.openWith(opSqliteAdapter as any, log, dbName, false)
}

export async function openTmpStore(): Promise<AztecSQLiteStore> {
  const open = getOpenFn()
  const opSqliteAdapter = (name: string) => open({ name })
  return AztecSQLiteStore.openWith(opSqliteAdapter as any, {} as any, undefined, true)
}
