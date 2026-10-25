/**
 * What carrying a retired rollup's records into this rollup's stores shares, whether they come from
 * this browser's retired databases or from the source generation's own rescans: a pass that runs once
 * and marks itself done, and the filing of records already stamped with their network.
 */
import type { IStorageAdapter } from "../storages/adapter"
import type { WithdrawalRecord } from "../services/bridge/types"
import type { WithdrawalStorage } from "../services/bridge/WithdrawalStorage"
import {
  isSettledSipaPhase,
  type SIPADepositRecord,
  type SIPADepositStore,
} from "../services/deposits/SIPADepositStore"

export interface MarkedPass {
  storage: Pick<IStorageAdapter, "getItem" | "setItem">
  /** Marks the pass done; read before anything else. */
  key: string
  /** Runs the writes while no account switch may commit; absent, they run as they are. */
  holdSession?: <T>(fn: () => Promise<T>) => Promise<T>
}

/**
 * `read`, then `write` under the hold, unless `key` is marked. A write that returns a `marker` marks
 * the pass done; `null` leaves it for the next boot. Resolves null when already done.
 */
export async function markedPass<R, T>(
  pass: MarkedPass,
  read: () => Promise<R>,
  write: (read: R) => Promise<{ value: T; marker: Record<string, unknown> | null }>,
): Promise<T | null> {
  if ((await pass.storage.getItem(pass.key)) !== null) return null
  const input = await read()
  const writes = async () => {
    const { value, marker } = await write(input)
    if (marker) {
      await pass.storage.setItem(pass.key, JSON.stringify({ at: Date.now(), ...marker }))
    }
    return value
  }
  return pass.holdSession ? pass.holdSession(writes) : writes()
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

export const isWithdrawalRecord = (value: unknown): value is WithdrawalRecord =>
  isRecord(value) && typeof value.localId === "string" && typeof value.phase === "string"

export const isSipaDepositRecord = (value: unknown): value is SIPADepositRecord =>
  isRecord(value) && typeof value.sipaAddress === "string" && typeof value.phase === "string"

export interface Filed<T> {
  created: T
  /** Records left behind because nothing told their network. */
  unstamped: number
}

/** Files the settled deposits not here yet, each as stamped; one without a network stays. */
export async function fileHistoricDeposits(
  store: Pick<SIPADepositStore, "load" | "get" | "create">,
  records: readonly SIPADepositRecord[],
): Promise<Filed<number>> {
  await store.load()
  const filed: Filed<number> = { created: 0, unstamped: 0 }
  for (const record of records) {
    if (!isSettledSipaPhase(record.phase)) continue
    if (!record.networkId) {
      filed.unstamped++
      continue
    }
    if (store.get(record.sipaAddress)) continue
    const { sipaAddress, ...rest } = record
    if (await store.create(sipaAddress, rest, { strict: true })) filed.created++
  }
  return filed
}

/** Files the withdrawals not here yet, by id or burn, each as stamped; one without a network stays. */
export async function fileHistoricWithdrawals(
  store: Pick<WithdrawalStorage, "load" | "get" | "getByL2TxHash" | "create">,
  records: readonly WithdrawalRecord[],
): Promise<Filed<WithdrawalRecord[]>> {
  await store.load()
  const filed: Filed<WithdrawalRecord[]> = { created: [], unstamped: 0 }
  for (const record of records) {
    if (!record.networkId) {
      filed.unstamped++
      continue
    }
    if (store.get(record.localId)) continue
    if (record.l2TxHash && store.getByL2TxHash(record.l2TxHash)) continue
    filed.created.push(await store.create(record, { strict: true }))
  }
  return filed
}
