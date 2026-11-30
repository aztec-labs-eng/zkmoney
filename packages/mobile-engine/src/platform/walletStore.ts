import { memoryBackend, type Database, type DatabaseBackend } from "@obsidion/front-core/headless"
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

/** The UTC day of this phone's last daily wallet ping, beside the accounts' records. */
const WALLET_OPENED_ON = "mobile.wallet-opened-on"

/**
 * The Session's `markWalletOpened` port: saves `day`, a UTC `YYYY-MM-DD`, in one transaction, and
 * resolves true only when it was not saved already, so the day's ping goes once. A sign-out
 * deletes it with the page's stores.
 */
export const markWalletOpened = (db: Database, day: string): Promise<boolean> =>
  db.write(async (w) => {
    if ((await w.get(WALLET_OPENED_ON)) === day) return false
    w.put(WALLET_OPENED_ON, day)
    return true
  })
