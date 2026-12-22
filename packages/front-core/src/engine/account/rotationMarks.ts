import type { Database, Write } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

export interface RotationMark {
  to: string
  from: string
}

export interface RotationMarks {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<RotationMark>>
  moved(from: string, to: string, w: Write): Promise<void>
}

export function rotationMarkTransition(
  current: RotationMark | undefined,
  next: RotationMark,
): RotationMark | undefined {
  if (next.from === next.to || current?.from === next.from) return undefined
  return next
}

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
