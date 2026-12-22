import type { Database } from "../store/database"
import { WalletError } from "../errors"
import { decodeRecord, persistentStore } from "../store/persistentStore"
import { derived, type ReadonlyStore } from "../store/store"
import { migratePreviousAccount } from "../../storageMigrations/previousAccount"

const PREFIX = "acct/previousAccount"
const ID = "previous"

export interface PreviousAccountMove {
  destination: string
  operationId: string
  expiresAtMs: number
  amount: bigint
}

interface Saved {
  id: typeof ID
  address: string
  move?: PreviousAccountMove
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const isMove = (v: unknown): v is PreviousAccountMove => {
  const move = v as Partial<PreviousAccountMove> | null
  return (
    typeof move?.destination === "string" &&
    typeof move.operationId === "string" &&
    Number.isFinite(move.expiresAtMs) &&
    typeof move.amount === "bigint"
  )
}

function savedOf(raw: string): Saved {
  const value = decodeRecord(raw) as Partial<Saved> | null
  if (
    value?.id === ID &&
    typeof value.address === "string" &&
    (value.move === undefined || isMove(value.move))
  )
    return value as Saved
  throw new WalletError("unknown", "the saved previous account is damaged")
}

export interface SavedPreviousAccount {
  readonly address: ReadonlyStore<string | undefined>
  save(address: string | undefined): Promise<void>
  move(address: string): Promise<PreviousAccountMove | undefined>
  saveMove(address: string, move: PreviousAccountMove): Promise<void>
  clearMove(address: string, operationId: string): Promise<void>
}

export function createSavedPreviousAccount({
  db,
  operations,
}: {
  db: Database
  operations: { ready: Promise<void> }
}): SavedPreviousAccount {
  const store = persistentStore<Saved>(db, {
    prefix: PREFIX,
    version: 2,
    id: (saved) => saved.id,
    decode: savedOf,
    load: "all",
    after: operations.ready,
    migrate: (from, w) => migratePreviousAccount(from, w, `${PREFIX}/${ID}`),
  })
  return {
    address: derived([store.view], (view) => view.records[0]?.address),
    async save(address) {
      if (address) {
        await store.apply(ID, (saved) =>
          saved && same(saved.address, address) ? undefined : { id: ID, address },
        )
      } else if (await store.get(ID)) {
        await store.remove(ID)
      }
    },
    async move(address) {
      const saved = await store.get(ID)
      return saved && same(saved.address, address) ? saved.move : undefined
    },
    async saveMove(address, move) {
      await store.apply(ID, (saved) => ({
        ...(saved && same(saved.address, address) ? saved : { id: ID, address }),
        move,
      }))
    },
    async clearMove(address, operationId) {
      await store.apply(ID, (saved) => {
        if (!saved || !same(saved.address, address) || saved.move?.operationId !== operationId)
          return
        return { id: saved.id, address: saved.address }
      })
    },
  }
}
