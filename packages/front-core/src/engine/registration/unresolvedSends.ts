import type { Database } from "../store/database"
import { WalletError } from "../errors"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import { isUnfundedSipaDeposit } from "../deposits/sipaDepositTransition"
import type { SipaDeposit } from "../deposits/sipaDeposits"
import type { ReadonlyStore } from "../store/store"
import { migrateUnresolvedSends } from "../../storageMigrations/unresolvedSends"

export interface UnresolvedSend {
  id: typeof HOLD
  address: string
  at: number
  submission?: string
}

export type UnresolvedSendEvent =
  | { type: "held"; send: Omit<UnresolvedSend, "id"> }
  | { type: "cleared"; only?: { address?: string; submission?: string } }

export const isHoldRefusal = (e: unknown): e is WalletError =>
  e instanceof WalletError &&
  (e.code === "deposit.sendHeld" ||
    e.code === "deposit.holdUnsaved" ||
    e.code === "deposit.holdNotDurable")

const HOLD = "send"

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function unresolvedSendTransition(
  saved: UnresolvedSend | undefined,
  e: UnresolvedSendEvent,
): UnresolvedSend | null | undefined {
  if (e.type === "held") {
    if (saved && (!e.send.submission || saved.submission !== e.send.submission))
      throw new WalletError("deposit.sendHeld")
    return { ...e.send, id: HOLD }
  }
  if (!saved) return undefined
  const { only } = e
  if (only?.address && !same(saved.address, only.address)) return undefined
  if (only?.submission && saved.submission !== only.submission) return undefined
  return null
}

export interface UnresolvedSends {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<UnresolvedSend>>
  apply(e: UnresolvedSendEvent): Promise<void>
}

export type UnresolvedSendState =
  | { status: "none" }
  | { status: "held"; send: UnresolvedSend }
  | { status: "unreadable" }
  | { status: "loading" }

export function unresolvedSendState(view: RecordSet<UnresolvedSend>): UnresolvedSendState {
  if (view.failed) return { status: "unreadable" }
  if (!view.loaded) return { status: "loading" }
  const [send] = view.records
  return send ? { status: "held", send } : { status: "none" }
}

export const depositsOffered = (state: UnresolvedSendState): boolean => state.status === "none"

export function holdArrival(
  send: Pick<UnresolvedSend, "address"> | undefined,
  deposits: readonly SipaDeposit[],
): SipaDeposit | undefined {
  if (!send) return undefined
  return deposits.find((r) => same(r.sipaAddress, send.address) && !isUnfundedSipaDeposit(r))
}

export function createUnresolvedSends({
  page,
  namespace,
  legacyKey,
}: {
  page: Database
  namespace: string
  legacyKey?: () => string | undefined
}): UnresolvedSends {
  const prefix = `${namespace}acct/unresolved-send`
  const store = persistentStore<UnresolvedSend>(page, {
    prefix,
    version: 1,
    id: (r) => r.id,
    load: "all",
    migrate: (from, w) => migrateUnresolvedSends(from, w, { prefix, hold: HOLD, legacyKey }),
  })
  return {
    ready: store.ready,
    view: store.view,
    apply: async (e) => {
      if (e.type === "held" && !page.durable()) throw new WalletError("deposit.holdNotDurable")
      const saving = store.ready.then(() =>
        page.write(async (w) => {
          const next = unresolvedSendTransition(await store.get(HOLD, w), e)
          if (next === null) await store.remove(HOLD, w)
          else if (next) await store.put(next, w)
        }),
      )
      if (e.type !== "held") return saving
      return saving.catch((err: unknown) => {
        if (isHoldRefusal(err)) throw err
        throw new WalletError("deposit.holdUnsaved", undefined, { cause: err })
      })
    },
  }
}
