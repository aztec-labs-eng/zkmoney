import type { Database, Write } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

/**
 * A passkey rotation moved the identity from `from` to `to` on this device. The keys stay, so
 * `to` is as current here as `from`, and holds what `from` settled on other rollups. Addresses
 * are lowercase.
 */
export interface RotationMark {
  to: string
  from: string
}

/** The namespace's rotation marks, one per account a move landed on. */
export interface RotationMarks {
  /** Resolves once the store opened: `moved` joins a write only after it. */
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<RotationMark>>
  /** Stages in `w`, the identity row's write, that the identity moved from `from` to `to`. */
  moved(from: string, to: string, w: Write): Promise<void>
}

/** The next mark for `to`; undefined when the move lands where it started or is saved already. */
export function rotationMarkTransition(
  current: RotationMark | undefined,
  next: RotationMark,
): RotationMark | undefined {
  if (next.from === next.to || current?.from === next.from) return undefined
  return next
}

/** The account a rotation moved to `account`, read from the loaded marks. */
export const movedFrom = (marks: readonly RotationMark[], account: string): string | undefined =>
  marks.find((mark) => mark.to === account.toLowerCase())?.from

export function createRotationMarks({ db }: { db: Database }): RotationMarks {
  const store = persistentStore<RotationMark>(db, {
    prefix: "acct/rotationMarks",
    version: 1,
    id: (mark) => mark.to,
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    async moved(from, to, w) {
      const next = { to: to.toLowerCase(), from: from.toLowerCase() }
      await store.apply(next.to, (current) => rotationMarkTransition(current, next), w)
    },
  }
}
