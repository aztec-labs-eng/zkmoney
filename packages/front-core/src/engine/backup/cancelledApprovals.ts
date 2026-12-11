import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

/** The cancelled approvals kept per account; the oldest goes first. */
const KEPT = 8

/**
 * The backup keys of adds this device cancelled after their approval was signed. The approval
 * stays usable until the account next changes, so an account that lists one of these keys got
 * that add after all. Keys are lowercase x‖y hex without `0x`.
 */
export interface CancelledApproval {
  /** The L1 account the add was for, lowercase. */
  owner: string
  keys: string[]
}

export type CancelledApprovalEvent = { type: "cancelled"; owner: string; key: string }

const bare = (hex: string) => hex.replace(/^0x/i, "").toLowerCase()

/** The record with the key added; undefined when it is listed already. */
export function cancelledApprovalTransition(
  current: CancelledApproval | undefined,
  event: CancelledApprovalEvent,
): CancelledApproval | undefined {
  const key = bare(event.key)
  const keys = current?.keys ?? []
  if (keys.includes(key)) return undefined
  return { owner: event.owner.toLowerCase(), keys: [...keys, key].slice(-KEPT) }
}

/** Whether `keys`, an account's key set, lists the key of an add cancelled here after signing. */
export function holdsCancelledKey(
  records: readonly CancelledApproval[],
  keys: readonly string[],
): boolean {
  return keys.some((key) => records.some((record) => record.keys.includes(bare(key))))
}

export interface CancelledApprovals {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<CancelledApproval>>
  /** Saves that the add of `key` to `owner` was cancelled after its approval was signed. */
  cancelled(owner: string, key: string): Promise<void>
}

export function createCancelledApprovals({ db }: { db: Database }): CancelledApprovals {
  const store = persistentStore<CancelledApproval>(db, {
    prefix: "acct/cancelledApprovals",
    version: 1,
    id: (record) => record.owner,
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    async cancelled(owner, key) {
      await store.apply(owner.toLowerCase(), (current) =>
        cancelledApprovalTransition(current, { type: "cancelled", owner, key }),
      )
    },
  }
}
