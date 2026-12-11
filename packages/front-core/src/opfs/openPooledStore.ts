import type { Logger } from "@aztec-labs/foundation/log"
import { diagnosticText } from "@obsidion/core/errors"
import { AztecSQLiteOPFSStore, SqlitePoolBusyError } from "@aztec-labs/kv-store/sqlite-opfs"

const WEBKIT_HELD_FILE_MESSAGE = "The object is in an invalid state."

export async function openPooledStore(
  log: Logger,
  name: string,
  directory: string,
  key?: Uint8Array,
): Promise<AztecSQLiteOPFSStore> {
  try {
    return await AztecSQLiteOPFSStore.open(log, name, false, directory, key)
  } catch (e) {
    if (e instanceof Error && diagnosticText(e) === WEBKIT_HELD_FILE_MESSAGE) {
      throw Object.assign(new SqlitePoolBusyError(directory), { cause: e })
    }
    throw e
  }
}
