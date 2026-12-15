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

export interface L1HistorySources {
  withdrawals: Loaded<WithdrawalRecord>
  deposits: RecordSet<SipaDeposit>
  moves: RecordSet<MoveRecord>
}

export interface L1HistoryContact {
  /** The burn's L2 hash, lowercase: its marker's key. */
  key: string
  input: UpsertL1WalletContactInput
}

/**
 * The L1 wallets the account's rebuilt burns paid: withdrawals another device sent, so this one
 * never saved their recipient. A burn that paid the wallet's own deposit address or a Savings move,
 * that bridged out to another chain, or that donated to a verified recipient names no Ethereum
 * wallet. A deposit's funder is never one: nothing on chain tells the user's wallet from a payer's.
 * Nor does it tell a donation to an unverified link, or an ether.fi address the user chose not to
 * save, from a withdrawal: both are saved.
 */
export function selectL1HistoryContacts({
  withdrawals,
  deposits,
  moves,
}: L1HistorySources): L1HistoryContact[] {
  if (!withdrawals.hydrated || !deposits.loaded || deposits.failed) return []
  if (!moves.loaded || moves.failed) return []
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
    // Only a release that paid the recipient: a burn still in flight may yet be recovered.
    if (!record.rebuilt || !l2TxHash || record.phase !== "done") return []
    if (record.bridgeOut || record.skyMove || record.vaultMove || record.intent) return []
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
          // An estimated start is the clock's, not the burn's: it would rank an old one as recent.
          ...(record.startTimeEstimated ? {} : { lastUsedAt: record.startTime }),
        },
      },
    ]
  })
}

export interface L1HistoryContactsDeps {
  db: Pick<Database, "getMany" | "write">
  contacts: Pick<Contacts, "ready" | "upsertL1WalletContacts">
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>
  moves: ReadonlyStore<RecordSet<MoveRecord>>
  /**
   * The history that rules burns out is in: the withdrawal rescan and the move replay passed, the
   * last deposit scan read every deposit address, and a rotated wallet's previous account's burns
   * and deposit addresses are read.
   */
  ready: ReadonlyStore<boolean>
}

/**
 * Saves each rebuilt burn's recipient as an Ethereum wallet contact, once per burn. A label the
 * user gave the address wins, and an address the user replaced or removed is not saved again.
 */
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
      // The markers commit with the contacts, so a failed write leaves both for the retry.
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
