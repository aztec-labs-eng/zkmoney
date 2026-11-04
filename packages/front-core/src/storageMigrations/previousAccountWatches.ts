/**
 * Storage migration: the previous-account watches older builds kept in one `RecordStorage` blob.
 * Remove when no supported build older than the one that writes `acct/previousAccountWatches` v1
 * remains.
 */
import type { Write } from "../engine/database"
import { WalletError } from "../engine/errors"
import { carryRecordBlob } from "./recordBlob"

export const PREVIOUS_ACCOUNT_WATCH_KEY = "obsidion_previous_account_watch"

/**
 * Version 1 carries every watch of the blob as saved. A blob that does not parse, or one watch that
 * fails `toRecord`, fails the open with nothing written: a watch can hold a move chunk in flight.
 * The blob stays for one release.
 */
export async function migratePreviousAccountWatches<R>(
  from: number | undefined,
  w: Write,
  store: { prefix: string; id(record: R): string },
  toRecord: (value: unknown, key: string) => R,
): Promise<void> {
  if (from !== undefined)
    throw new WalletError("invariant", `previousAccountWatches: unknown version ${from}`)
  await carryRecordBlob(w, PREVIOUS_ACCOUNT_WATCH_KEY, store, toRecord)
}
