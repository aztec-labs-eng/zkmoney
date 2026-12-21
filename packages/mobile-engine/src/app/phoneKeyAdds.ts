// The adds that put this phone's key on the account, which the bell names by that key. A rotation
// record names its key only while it lasts, and the bell lists an add's end after its record goes, so
// the page keeps those adds with the account's records.
import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import {
  derived,
  memoryStore,
  type BackupRotationRecord,
  type Database,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { isPhoneKeyId } from "./protection"

const KEY = "mobile/phoneKeyAdds"

/** The attempts in `records` that add this phone's key, by the mark on the key's credential id. */
export const phoneKeyAttempts = (records: readonly BackupRotationRecord[]): string[] =>
  records
    .filter(({ backup }) => isPhoneKeyId(backup.credentialId))
    .map(({ attemptId }) => attemptId)

const ids = (value: unknown): string[] =>
  Array.isArray(value) && value.every((id) => typeof id === "string") ? value : []

/**
 * The attempts that add this phone's key: those `live` names, and those kept in `db`, the account's
 * records. Each new one is kept and none is dropped: an account adds its second key once, so it keeps
 * a few at most. When the kept ones fail to read, the page saves nothing over them.
 */
export function keptPhoneKeyAdds(
  live: ReadonlyStore<readonly string[]>,
  db: Database,
): { attempts: ReadonlyStore<readonly string[]>; close(): void } {
  const kept = memoryStore<readonly string[] | undefined>(undefined)
  let saves = false
  void bestEffort(
    "unknown",
    db.get(KEY).then((value) => ({ value })),
  ).then((read) => {
    saves = read !== undefined
    const value = read?.value
    kept.set(value === undefined ? [] : bestEffortSync("unknown", () => ids(JSON.parse(value)), []))
  })
  const keep = () => {
    const current = kept.get()
    const more = current && live.get().filter((id) => !current.includes(id))
    if (!current || !more?.length) return
    const next = [...current, ...more]
    kept.set(next)
    if (!saves) return
    void bestEffort(
      "unknown",
      db.write(async (w) => w.put(KEY, JSON.stringify(next))),
    )
  }
  const offs = [live.subscribe(keep), kept.subscribe(keep)]
  return {
    attempts: derived([live, kept] as const, (live, kept) => [
      ...new Set([...(kept ?? []), ...live]),
    ]),
    close: () => offs.forEach((off) => off()),
  }
}
