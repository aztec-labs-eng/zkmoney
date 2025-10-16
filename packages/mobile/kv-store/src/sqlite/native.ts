import type { Logger } from "@aztec/foundation/log"
import { open } from "react-native-nitro-sqlite"

import { AztecSQLiteStore } from "./store.js"

export async function createStore(name: string, _config: any, log: Logger) {
  return AztecSQLiteStore.openWith(open as any, log, name, false)
}

export function openTmpStore(): Promise<AztecSQLiteStore> {
  return AztecSQLiteStore.openWith(open as any, {} as any, undefined, true)
}
