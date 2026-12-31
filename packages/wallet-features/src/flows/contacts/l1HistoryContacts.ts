import { getAddress, isAddress } from "viem"
import { VERIFIED_DONATION_RECIPIENTS } from "@obsidion/sdk"
import {
  UNLABELED_L1_NAME,
  burnForMove,
  isZeroAddress,
  task,
  type Contacts,
  type Database,
  type Loaded,
  type MoveRecord,
  type ReadonlyStore,
  type RecordSet,
  type SipaDeposit,
  type Task,
  type UpsertL1WalletContactInput,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"

/** One marker per burn whose recipient was saved, so a contact the user removes stays removed. */
const SYNCED_PREFIX = "acct/l1HistoryContacts/"
const lower = (value: string) => value.toLowerCase()

export type L1HistorySources = {
  withdrawals: Loaded<WithdrawalRecord>
  deposits: RecordSet<SipaDeposit>
  moves: RecordSet<MoveRecord>
}

export type L1HistoryContact = { key: string; input: UpsertL1WalletContactInput }

/**
 * Rebuilt withdrawal recipients to save as unlabeled Ethereum wallet contacts. Skips bridge-outs,
 * Savings moves, intents, escrows, own deposit addresses and verified donation recipients. Never saves
 * deposit funders; unverified donations and unsaved ether.fi addresses are indistinguishable on
 * chain and are saved.
 */
export function selectL1HistoryContacts({
  withdrawals,
  deposits,
  moves,
}: L1HistorySources): L1HistoryContact[] {
  if (!withdrawals.hydrated || !deposits.loaded || deposits.failed || !moves.loaded || moves.failed)
    return []
  const own = new Set(
    deposits.records
      .flatMap((d) => [d.sipaAddress, ...(d.direct?.executor ? [d.direct.executor] : [])])
      .map(lower),
  )
  const moveBurns = new Set(
    moves.records.flatMap((move) => burnForMove(move, withdrawals.records)?.localId ?? []),
  )
  return withdrawals.records.flatMap((record): L1HistoryContact[] => {
    const { recipient, l2TxHash } = record
    if (!record.rebuilt || !l2TxHash || record.phase !== "done") return []
    if (record.bridgeOut || record.vaultMove || record.intent || record.toEscrow) return []
    if (moveBurns.has(record.localId) || own.has(lower(recipient))) return []
    if (!isAddress(recipient) || isZeroAddress(recipient)) return []
    if (getAddress(recipient) in VERIFIED_DONATION_RECIPIENTS) return []
    return [
      {
        key: lower(l2TxHash),
        input: {
          name: UNLABELED_L1_NAME,
          address: getAddress(recipient),
          provider: "manual",
          provenance: "saved-recipient",
          ...(record.startTimeEstimated ? {} : { lastUsedAt: record.startTime }),
        },
      },
    ]
  })
}

export type L1HistoryContactsDeps = {
  db: Pick<Database, "getMany" | "write">
  contacts: Pick<Contacts, "ready" | "upsertL1WalletContacts">
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>
  moves: ReadonlyStore<RecordSet<MoveRecord>>
  ready: ReadonlyStore<boolean>
}

/** Saves each rebuilt burn's recipient as an Ethereum wallet contact once per burn. */
export function l1HistoryContacts(deps: L1HistoryContactsDeps): Task {
  return task("l1HistoryContacts", {
    needs: {},
    when: deps.ready,
    on: { withdrawals: deps.withdrawals, deposits: deps.deposits, moves: deps.moves },
    every: "once",
    backoff: { baseMs: 1_000, maxMs: 60_000 },
    run: async ({ withdrawals, deposits, moves, signal }) => {
      const found = selectL1HistoryContacts({ withdrawals, deposits, moves })
      if (found.length === 0) return
      const seen = await deps.db.getMany(found.map((c) => SYNCED_PREFIX + c.key))
      const fresh = found.filter((_, i) => seen[i] === undefined)
      if (fresh.length === 0) return
      await deps.contacts.ready
      if (signal.aborted) return
      await deps.db.write(async (w) => {
        await deps.contacts.upsertL1WalletContacts(
          fresh.map((c) => c.input),
          w,
        )
        for (const c of fresh) w.put(SYNCED_PREFIX + c.key, "1")
      })
    },
  })
}
