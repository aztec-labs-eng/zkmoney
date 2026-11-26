import { memoryBackend, type DatabaseBackend } from "@obsidion/front-core/headless"
import { openWalletDatabase, opfsAvailable } from "@obsidion/front-core/opfs"

export interface WalletStore {
  backend: DatabaseBackend
  close(): Promise<void>
}

/**
 * What the web wallet keeps on disk of each account: its activity and deposits, how far their scans
 * got, and its contact book. front-core opens it under the web's names, beside the PXE's data and
 * encrypted as the PXE's is. It is in memory only where the web view has no OPFS.
 */
export async function openWalletStore(
  rollupAddress: string,
  key?: Uint8Array,
): Promise<WalletStore> {
  if (!(await opfsAvailable())) return { backend: memoryBackend(), close: async () => {} }
  const backend = await openWalletDatabase(rollupAddress, true, key)
  return { backend, close: backend.close }
}
