import { convertRetiredMoves, type SkyHoldingRef } from "../../storageMigrations/savingsMoves"
import { flagUnboundMoves } from "../../storageMigrations/unboundMoves"
export type { SkyHoldingRef } from "../../storageMigrations/savingsMoves"
import type { Address, Hash } from "viem"
import type { Database, Write } from "../store/database"
import { WalletError } from "../errors"
import { isMoveSettled, moveTransition, type MoveEvent, type MoveRecord } from "./moveTransition"
import {
  encodeRecord,
  loadRecords,
  persistentStore,
  type RecordSet,
} from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

export interface MoveStore {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<MoveRecord>>
  get(id: string, w?: Write): Promise<MoveRecord | undefined>
  apply(id: string, event: MoveEvent, w?: Write): Promise<MoveRecord | undefined>
  open(): Promise<readonly MoveRecord[]>
}

const PREFIX = "acct/moves"
const VERSION_KEY = "acct/meta/moves"
const VERSION = 3

export interface SavedMovesSource {
  withdrawals: Promise<unknown>
  sky: () => Promise<SkyHoldingRef | undefined>
}

export function createMoveStore(db: Database, saved?: SavedMovesSource): MoveStore {
  const converted =
    saved &&
    (async () => {
      await saved.withdrawals
      const [version] = await db.getMany([VERSION_KEY])
      return version === undefined ? convertRetiredMoves(db, saved.sky) : undefined
    })()
  const store = persistentStore<MoveRecord>(db, {
    prefix: PREFIX,
    version: VERSION,
    id: (record) => record.id,
    load: "all",
    ...(converted ? { after: converted } : {}),
    async migrate(from, w) {
      if (from === 1 || from === 2) return flagUnboundMoves(db, w, `${PREFIX}/`)
      if (from !== undefined) throw new WalletError("invariant", `moves: unknown version ${from}`)
      for (const record of (await converted)?.records ?? [])
        w.put(`${PREFIX}/${record.id}`, encodeRecord(record))
    },
  })
  return {
    ready: store.ready,
    view: store.view,
    get: (id, w) => store.get(id, w),
    apply: (id, event, w) => store.apply(id, (record) => moveTransition(record, event), w),
    open: async () => (await loadRecords(store.view)).filter((record) => !isMoveSettled(record)),
  }
}

export async function noteRefundedMoves(
  moves: Pick<MoveStore, "view" | "apply">,
  deposits: readonly { leafIndex: string; amount: string }[],
  refund: { to: Address; txHash: Hash; at: number },
): Promise<void> {
  if (!deposits.length) return
  const refunded = (move: MoveRecord) =>
    move.phase === "migrated" &&
    !!move.deposit &&
    deposits.some(
      (d) =>
        d.leafIndex === String(move.deposit?.inboxIndex) &&
        d.amount === String(move.deposit?.amount),
    )
  for (const move of await loadRecords(moves.view))
    if (refunded(move)) await moves.apply(move.id, { type: "recovered", ...refund })
}
