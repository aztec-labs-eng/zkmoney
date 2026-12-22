import { createLogger } from "@aztec-labs/foundation/log"
import type { AztecAsyncMap } from "@aztec-labs/kv-store"
import {
  AztecSQLiteOPFSStore,
  listStores,
  storePoolDirectory,
} from "@aztec-labs/kv-store/sqlite-opfs"
import type { DatabaseBackend } from "../engine/store/database"
import { kvBackend } from "../engine/store/kvBackend"
import { WALLET_DATABASE_PREFIX, walletDatabaseName } from "../engine/store/storeNames"
import { openPooledStore } from "./openPooledStore"

export interface WalletDatabase extends DatabaseBackend {
  state: AztecAsyncMap<string, string>
  close(): Promise<void>
}

export async function openWalletDatabase(
  version: string,
  persistent: boolean,
  key?: Uint8Array,
): Promise<WalletDatabase> {
  const log = createLogger("front-core:wallet-store")
  const name = walletDatabaseName(version)
  const store = persistent
    ? await openPooledStore(log, name, storePoolDirectory(name), key)
    : await AztecSQLiteOPFSStore.open(log, undefined, true)
  const state = store.openMap<string, string>("state")
  return { ...kvBackend(store, state), state, close: () => store.close() }
}

export async function listWalletDatabases(): Promise<string[]> {
  return (await listStores())
    .filter((name) => name.startsWith(WALLET_DATABASE_PREFIX))
    .map((name) => name.slice(WALLET_DATABASE_PREFIX.length))
}
