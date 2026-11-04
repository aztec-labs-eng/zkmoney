import type { Hex } from "viem"
import { migratePreviousAccountWatches } from "../storageMigrations/previousAccountWatches"
import type { Database } from "./database"
import { WalletError } from "./errors"
import { strictRecords, type StrictRecords } from "./strictRecords"

/** The move chunk in flight from the previous account, saved before its transfer leaves. */
export interface PreviousAccountMove {
  source: string
  destination: string
  txHash: Hex
  /** Capped when saved; never recomputed. */
  expiresAtMs: number
  /** Atomic units, decimal. */
  amount: string
}

/**
 * The watch over the one-key account a rotated wallet left: open until `watchUntilMs` and past it
 * until a check proves the account empty. `closedAtMs` dates the close and `lastCheckAtMs` a closed
 * watch's last daily check.
 */
export interface PreviousAccountWatch {
  /** The one-key account's L2 address; the record key. */
  address: string
  watchUntilMs: number
  closed?: true
  closedAtMs?: number
  lastCheckAtMs?: number
  move?: PreviousAccountMove
}

const isStr = (v: unknown): v is string => typeof v === "string"
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)

function isMove(v: unknown): v is PreviousAccountMove {
  return (
    isObj(v) &&
    isStr(v.source) &&
    isStr(v.destination) &&
    isStr(v.txHash) &&
    /^0x[0-9a-fA-F]{64}$/.test(v.txHash) &&
    isNum(v.expiresAtMs) &&
    isStr(v.amount) &&
    /^\d+$/.test(v.amount)
  )
}

function isWatch(v: unknown, key: string): v is PreviousAccountWatch {
  return (
    isObj(v) &&
    isStr(v.address) &&
    v.address.toLowerCase() === key &&
    isNum(v.watchUntilMs) &&
    (v.closed === undefined || v.closed === true) &&
    (v.closedAtMs === undefined || isNum(v.closedAtMs)) &&
    (v.lastCheckAtMs === undefined || isNum(v.lastCheckAtMs)) &&
    (v.move === undefined || isMove(v.move))
  )
}

/** One watch per previous account; one that does not read drops no chunk in flight. */
export type PreviousAccountWatches = Omit<StrictRecords<PreviousAccountWatch>, "removeIf">

/** A stored watch, or a throw that fails the read. */
export function watchOf(value: unknown, key: string): PreviousAccountWatch {
  if (!isWatch(value, key))
    throw new WalletError("unknown", `previous account watch ${key} is damaged`)
  return value
}

export function createPreviousAccountWatches({ db }: { db: Database }): PreviousAccountWatches {
  return strictRecords(db, {
    prefix: "acct/previousAccountWatches",
    field: "address",
    check: watchOf,
    migrate: (from, w, store) => migratePreviousAccountWatches(from, w, store, watchOf),
  })
}
