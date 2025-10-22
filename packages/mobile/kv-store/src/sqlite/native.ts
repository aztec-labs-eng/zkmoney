import type { Logger } from "@aztec/foundation/log"

import { AztecSQLiteStore } from "./store.js"

// Type definition for the open function from react-native-nitro-sqlite
type NitroSQLiteOpen = any // This will be the actual open function passed from the caller

// Store the injected open function
let injectedOpenFn: NitroSQLiteOpen | null = null

/**
 * Initialize the SQLite native module.
 * This MUST be called from app code (not library code) to ensure React Native bridge is ready.
 *
 * @example
 * ```typescript
 * import { open } from "react-native-nitro-sqlite"
 * import { initializeSQLiteNative } from "@aztec/kv-store/sqlite"
 *
 * // In your App.tsx or main entry point:
 * initializeSQLiteNative(open)
 * ```
 */
export function initializeSQLiteNative(openFn: NitroSQLiteOpen) {
  injectedOpenFn = openFn
}

function getOpenFn(): NitroSQLiteOpen {
  if (!injectedOpenFn) {
    throw new Error(
      "SQLite native module not initialized. " +
        "Call initializeSQLiteNative(open) in your app's entry point before using kv-store.",
    )
  }
  return injectedOpenFn
}

export async function createStore(name: string, _config: any, log: Logger) {
  const open = getOpenFn()
  return AztecSQLiteStore.openWith(open as any, log, name, false)
}

export async function openTmpStore(): Promise<AztecSQLiteStore> {
  const open = getOpenFn()
  return AztecSQLiteStore.openWith(open as any, {} as any, undefined, true)
}
