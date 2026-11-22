import { migrateUpgradeLocks } from "../../storageMigrations/upgradeLocks"
import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

/** An L1 block, by number and hash. */
export interface L1Tip {
  number: bigint
  hash: string
}

/**
 * What this browser knows of one account's upgrade. Each mark names the deployment (its portal) it
 * holds for, so a profile that pins another deployment reads none of it.
 */
export interface UpgradeLockRecord {
  /** Lowercase. */
  account: string
  /** Taken from an upgrade's start until the account is fully upgraded here, with Home's figures. */
  held?: { portal: string; main?: bigint; savings?: bigint }
  /** The deployment the account is current on. */
  current?: string
  /** The deployment a new identity was made on: it holds nothing on another rollup. */
  createdOn?: string
  /** Per `<portal>/<source>`: settled, or the L1 tip that closed its latest empty read. */
  sources?: Readonly<Record<string, "settled" | L1Tip>>
  /** The sources of the unfinished runs the last release left behind: no complete check listed them. */
  setAside?: { portal: string; sources: readonly string[] }
}

/** Held, Home shows the account at what the upgrade will land; released, it is current here. */
export type UpgradeLock =
  | { state: "pending" }
  | { state: "held"; main?: bigint; savings?: bigint }
  | { state: "released" }

/** A complete read of a source frozen on another rollup: empty up to `tip`, or funds left. */
export type RetiredSourceRead = { empty: false } | { empty: true; tip: L1Tip; priorFinal: boolean }

export type UpgradeLockEvent =
  | { type: "take"; portal: string; main?: bigint; savings?: bigint }
  /**
   * The account's saved runs were read: an unfinished one takes the lock with no figure, unless the
   * last release set it aside and no check lists its source again (`listed`).
   */
  | { type: "runsRead"; portal: string; unfinished: readonly string[]; listed?: readonly string[] }
  /**
   * Refused while a run saved on this deployment has not reached `done` (`unfinished`, by source),
   * unless a complete check that finds nothing to move or resume no longer lists its source:
   * `listed`, absent without one.
   */
  | { type: "release"; portal: string; unfinished: readonly string[]; listed?: readonly string[] }
  | { type: "createdHere"; portal: string }
  | { type: "newAccount"; portal: string }
  | { type: "sourceRead"; portal: string; source: string; read: RetiredSourceRead }

export function selectUpgradeLock(
  record: UpgradeLockRecord | undefined,
  portal: string,
): UpgradeLock {
  const held = record?.held
  if (held?.portal === portal)
    return {
      state: "held",
      main: held.main,
      ...(held.savings === undefined ? {} : { savings: held.savings }),
    }
  return record?.current === portal ? { state: "released" } : { state: "pending" }
}

/**
 * The record after `e`, or undefined when it does not apply: a take keeps a held lock's figure,
 * marks land only on a pending account, and a source settles only once the account is current here,
 * on an empty read whose prior one closed at a final block.
 */
export function upgradeLockTransition(
  account: string,
  current: UpgradeLockRecord | undefined,
  e: UpgradeLockEvent,
): UpgradeLockRecord | undefined {
  const record = current ?? { account }
  const state = selectUpgradeLock(current, e.portal).state
  switch (e.type) {
    case "take":
      if (state === "held") return undefined
      return { ...record, held: { portal: e.portal, main: e.main, savings: e.savings } }
    case "runsRead": {
      const aside = record.setAside?.portal === e.portal ? record.setAside.sources : []
      const holds = e.unfinished.some((s) => !aside.includes(s) || !!e.listed?.includes(s))
      return holds && state !== "held" ? { ...record, held: { portal: e.portal } } : undefined
    }
    case "release":
      // A run whose source the check no longer lists has nothing left for the lock to cover.
      if (state === "released" || e.unfinished.some((s) => !e.listed || e.listed.includes(s)))
        return undefined
      return {
        ...record,
        held: undefined,
        current: e.portal,
        setAside: e.unfinished.length ? { portal: e.portal, sources: e.unfinished } : undefined,
      }
    case "createdHere":
      return state === "pending" ? { ...record, current: e.portal } : undefined
    case "newAccount":
      return state === "pending" ? { ...record, createdOn: e.portal, current: e.portal } : undefined
    case "sourceRead": {
      const key = `${e.portal}/${e.source}`
      const { [key]: saved, ...others } = record.sources ?? {}
      if (!e.read.empty) return saved === undefined ? undefined : { ...record, sources: others }
      if (state !== "released" || saved === "settled") return undefined
      const next = saved !== undefined && e.read.priorFinal ? "settled" : e.read.tip
      return { ...record, sources: { ...others, [key]: next } }
    }
  }
}

/** Nothing is left to read on `source`: the account was made here, or is current with it settled. */
export function selectSourceSettled(
  record: UpgradeLockRecord | undefined,
  portal: string,
  source: string,
): boolean {
  if (record?.createdOn === portal) return true
  return (
    selectUpgradeLock(record, portal).state === "released" &&
    record?.sources?.[`${portal}/${source}`] === "settled"
  )
}

/** The L1 tip that closed the latest empty read of `source`, while it has not settled. */
export function selectSourceCandidate(
  record: UpgradeLockRecord | undefined,
  portal: string,
  source: string,
): L1Tip | undefined {
  const saved = record?.sources?.[`${portal}/${source}`]
  return saved === "settled" ? undefined : saved
}

export interface UpgradeLocks {
  readonly view: ReadonlyStore<RecordSet<UpgradeLockRecord>>
  /**
   * Resolves to the saved record, or undefined when `event` does not apply or `signal` ended before
   * the write ran.
   */
  apply(
    account: string,
    event: UpgradeLockEvent,
    signal?: AbortSignal,
  ): Promise<UpgradeLockRecord | undefined>
}

/** Every account's upgrade lock, at the root of the page's `db`. */
export function createUpgradeLocks({ db }: { db: Database }): UpgradeLocks {
  const prefix = "webwallet.upgrade/locks"
  const store = persistentStore<UpgradeLockRecord>(db, {
    prefix,
    version: 1,
    id: (record) => record.account,
    migrate: (from, w) => migrateUpgradeLocks(from, w, { db, prefix }),
    load: "all",
  })
  return {
    view: store.view,
    apply: (account, event, signal) => {
      const id = account.toLowerCase()
      return store.apply(id, (current) =>
        signal?.aborted ? undefined : upgradeLockTransition(id, current, event),
      )
    },
  }
}
