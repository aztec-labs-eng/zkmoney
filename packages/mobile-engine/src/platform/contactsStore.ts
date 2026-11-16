import { createLogger } from "@aztec-labs/foundation/log"
import { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { kvBackend, memoryBackend, type DatabaseBackend } from "@obsidion/front-core"
import { opfsAvailable } from "./pxeStore"

export interface ContactsStore {
  backend: DatabaseBackend
  close(): Promise<void>
}

/**
 * The contact book's data, the one record the chain cannot give back: what a person saved. It is
 * sqlite over OPFS beside the PXE's, named by rollup as the PXE's is, and in memory only where the
 * web view has no OPFS.
 */
export async function openContactsStore(rollupAddress: string): Promise<ContactsStore> {
  if (!(await opfsAvailable())) return { backend: memoryBackend(), close: async () => {} }
  const store = await AztecSQLiteOPFSStore.open(
    createLogger("mobile-engine:contacts:data"),
    `contacts_${rollupAddress}`,
    false,
    `.aztec-kv-contacts-${rollupAddress}`,
  )
  return {
    backend: kvBackend(store, store.openMap<string, string>("state")),
    close: () => store.close(),
  }
}
