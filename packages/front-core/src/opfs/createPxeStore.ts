import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { createLogger } from "@aztec-labs/foundation/log"
import { pxeStoreNames } from "../engine/store/storeNames"
import { openPooledStore } from "./openPooledStore"

export async function opfsAvailable(): Promise<boolean> {
  if (typeof navigator.storage?.getDirectory !== "function") return false
  if (typeof navigator.locks?.request !== "function") return false
  try {
    await navigator.storage.getDirectory()
    return true
  } catch {
    return false
  }
}

export async function createPxeStore(
  rollupAddress: string,
  digest: string | undefined,
  key?: Uint8Array,
): Promise<AztecSQLiteOPFSStore> {
  const log = createLogger("front-core:pxe:data")
  if (!(await opfsAvailable())) {
    log.warn("OPFS unavailable (private browsing?): PXE store runs in memory and is lost on reload")
    return AztecSQLiteOPFSStore.open(log, undefined, true)
  }
  const { dbName, directory } = pxeStoreNames(rollupAddress, digest)
  return openPooledStore(log, dbName, directory, key)
}
