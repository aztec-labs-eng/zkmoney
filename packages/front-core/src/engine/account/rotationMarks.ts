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
  /**
   * Set when the catch-up made the move, so no add here moved what `from` holds: Home says the money
   * there stays until it is moved, until the previous account's check finds none. `afterAll`: the
   * add that ran is one this device cancelled after approving it; `elsewhere`, any other.
   */
  left?: "elsewhere" | "afterAll"
}

/** The namespace's rotation marks, one per account a move landed on. */
export interface RotationMarks {
  /** Resolves once the store opened: `moved` joins a write only after it. */
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<RotationMark>>
  /**
   * Stages in `w`, the identity row's write, that the identity moved from `from` to `to`, with
   * `left` when the catch-up made the move.
   */
  moved(from: string, to: string, w: Write, left?: RotationMark["left"]): Promise<void>
  /** Drops the line about the money left behind on the move to `to`. */
  settled(to: string): Promise<void>
}

export type RotationMarkEvent =
  | { type: "moved"; mark: RotationMark }
  /** The previous account's check found nothing left there. */
  | { type: "settled" }

/**
 * The next mark for `to`; undefined when the move lands where it started or is saved already, or
 * when nothing is left to settle.
 */
export function rotationMarkTransition(
  current: RotationMark | undefined,
  event: RotationMarkEvent,
): RotationMark | undefined {
  switch (event.type) {
    case "moved": {
      const next = event.mark
      return next.from === next.to || current?.from === next.from ? undefined : next
    }
    case "settled": {
      if (!current?.left) return undefined
      const { left: _left, ...settled } = current
      return settled
    }
  }
}

/** The account a rotation moved to `account`, read from the loaded marks. */
export const movedFrom = (marks: readonly RotationMark[], account: string): string | undefined =>
  marks.find((mark) => mark.to === account.toLowerCase())?.from

/** The mark of the catch-up's move to `account` while its money left behind is unsettled. */
export const leftBehind = (
  marks: readonly RotationMark[],
  account: string,
): (RotationMark & Required<Pick<RotationMark, "left">>) | undefined =>
  marks.find(
    (mark): mark is RotationMark & Required<Pick<RotationMark, "left">> =>
      mark.to === account.toLowerCase() && mark.left !== undefined,
  )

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
    async moved(from, to, w, left) {
      const mark = { to: to.toLowerCase(), from: from.toLowerCase(), ...(left && { left }) }
      await store.apply(
        mark.to,
        (current) => rotationMarkTransition(current, { type: "moved", mark }),
        w,
      )
    },
    async settled(to) {
      await store.apply(to.toLowerCase(), (current) =>
        rotationMarkTransition(current, { type: "settled" }),
      )
    },
  }
}
