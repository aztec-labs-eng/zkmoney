import type { Database, Write } from "./database"
import { WalletError } from "./errors"
import { decodeRecord, encodeRecord, persistentStore, type RecordSet } from "./persistentStore"
import { isUnfundedSipaDeposit } from "./sipaDepositTransition"
import type { SipaDeposit } from "./sipaDeposits"
import type { ReadonlyStore } from "./store"

/**
 * A desktop deposit whose send was approved with no known hash. The browser wallet may still send
 * it, so the deposit screen holds new funding until funds reach that address or the user starts
 * again.
 */
export interface UnresolvedSend {
  id: typeof HOLD
  address: string
  /** Epoch ms of the approval. */
  at: number
  /** The desktop submission approved; every approval of one submission carries the same id. */
  submission?: string
}

export type UnresolvedSendEvent =
  /** Saved before each approval; another submission's hold refuses it. */
  | { type: "held"; send: Omit<UnresolvedSend, "id"> }
  /** With `only`, only a hold that matches every field given goes. */
  | { type: "cleared"; only?: { address?: string; submission?: string } }

/** One hold per account. */
const HOLD = "send"

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The hold after `e`: null removes it, undefined leaves it. */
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
  /** Resolves once the event's change is saved; a refused hold rejects with `deposit.sendHeld`. */
  apply(e: UnresolvedSendEvent): Promise<void>
}

/** The hold as the deposit screen reads it; `unreadable` while the store failed to open or read. */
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

/** New funding starts only once the saved holds are read and none stands. */
export const depositsOffered = (state: UnresolvedSendState): boolean => state.status === "none"

/**
 * The deposit that ended a hold: funds reached its address. A published address already has an
 * unfunded record from discovery, which proves nothing.
 */
export function holdArrival(
  send: Pick<UnresolvedSend, "address"> | undefined,
  deposits: readonly SipaDeposit[],
): SipaDeposit | undefined {
  if (!send) return undefined
  return deposits.find((r) => same(r.sipaAddress, send.address) && !isUnfundedSipaDeposit(r))
}

/**
 * The legacy marker an older build saved under the page's root, as this store keeps it; undefined
 * for one that does not read as a hold.
 */
function carried(raw: string): UnresolvedSend | undefined {
  let parsed: Partial<UnresolvedSend> | null
  try {
    parsed = decodeRecord(raw) as Partial<UnresolvedSend> | null
  } catch {
    return undefined // the decode boundary: an unreadable marker reads as no hold
  }
  if (!parsed || typeof parsed.address !== "string" || typeof parsed.at !== "number")
    return undefined
  const send: UnresolvedSend = { id: HOLD, address: parsed.address, at: parsed.at }
  if (typeof parsed.submission === "string") send.submission = parsed.submission
  return send
}

/**
 * The account's hold, in its namespace. Version 1 carries the marker older builds saved under the
 * page's root for this network and account, and removes it in the same write: the chain cannot say
 * that a desktop approval may still send. A marker that does not read as a hold is dropped, so the
 * open never fails on it.
 */
export function createUnresolvedSends({
  page,
  namespace,
  legacyKey,
}: {
  /** The page's database: the store's keys sit under `namespace`, the legacy marker at its root. */
  page: Database
  namespace: string
  /** The legacy marker's key, read at the first open; undefined when no address is known. */
  legacyKey?: () => string | undefined
}): UnresolvedSends {
  const store = persistentStore<UnresolvedSend>(page, {
    prefix: `${namespace}acct/unresolved-send`,
    version: 1,
    id: (r) => r.id,
    load: "all",
    async migrate(from, w: Write) {
      if (from !== undefined)
        throw new WalletError("invariant", `unresolvedSends: unknown version ${from}`)
      const key = legacyKey?.()
      if (!key) return
      const raw = await w.get(key)
      if (raw === undefined) return
      const send = carried(raw)
      if (send) w.put(`${namespace}acct/unresolved-send/${HOLD}`, encodeRecord(send))
      w.remove(key)
    },
  })
  return {
    ready: store.ready,
    view: store.view,
    apply: async (e) => {
      await store.ready
      await page.write(async (w) => {
        const next = unresolvedSendTransition(await store.get(HOLD, w), e)
        if (next === null) await store.remove(HOLD, w)
        else if (next) await store.put(next, w)
      })
    },
  }
}
