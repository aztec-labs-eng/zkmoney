import { getAddress, isAddress, type Address } from "viem"

import { isZeroAddress } from "../../utils/validate"

import {
  UNLABELED_L1_NAME,
  isUserLabel,
  type Contact,
  type Contacts,
  type UpsertL1WalletContactInput,
} from "./contacts"
import type { EnsNames } from "../../core/services/ens"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import { withdrawalRecipients } from "../../core/services/bridge/withdrawalRecipients"
import type { BridgeInRecord } from "../../core/services/crossChain/types"
import { bridgeInPaying } from "../deposits/bridgeIns"
import { depositFunder } from "../deposits/depositFunding"
import type { SipaDeposit } from "../deposits/sipaDeposits"
import { burnForMove, type MoveRecord } from "../moves/moveTransition"
import { bestEffort, WalletError } from "../errors"
import { task, type Task } from "../runtime/runtime"
import type { Database } from "../store/database"
import type { RecordSet } from "../store/persistentStore"
import type { Loaded } from "../store/recordSource"
import type { ReadonlyStore } from "../store/store"

const UNKNOWN_PROVIDER = "unknown"

/** Provider slug of the saved ether.fi Cash address; a real slug, so it never collapses into a manual row. */
export const ETHERFI_PROVIDER = "etherfi"

/** The name an ether.fi Cash address is saved under. */
export const ETHERFI_CONTACT_NAME = "ether.fi Cash"

export const isEtherfiContact = (entry: Contact) =>
  entry.addressKind === "ethereum-l1" && entry.l1Wallet?.provider === ETHERFI_PROVIDER

/** The most recently used live ether.fi Cash address of `book`; undefined while it reads. */
export function savedEtherfiAddress({
  records,
  loaded,
  failed,
}: RecordSet<Contact>): Address | null | undefined {
  if (failed) return null
  if (!loaded) return undefined
  // A removed row is a tombstone that a later save revives.
  const [row] = records
    .filter((e) => {
      const w = e.l1Wallet
      return isEtherfiContact(e) && !!w && (!w.deletedAt || (w.lastUsedAt ?? 0) > w.deletedAt)
    })
    .sort((a, b) => (b.l1Wallet!.lastUsedAt ?? 0) - (a.l1Wallet!.lastUsedAt ?? 0))
  return row ? (row.address as Address) : null
}

export interface UpsertDepositL1WalletContactParams {
  address: string
  walletId?: string | null
  walletName?: string | null
  walletImageUrl?: string | null
  walletProvider?: string | null
  lastUsedAt?: number
}

/**
 * Persist the on-chain funder as a deposit-attested L1 contact. A token mint reports the zero
 * address — skip it, it is not a wallet.
 */
export async function upsertDepositL1WalletContact(
  contacts: Pick<Contacts, "upsertL1WalletContact">,
  {
    address,
    walletId,
    walletName,
    walletImageUrl,
    walletProvider,
    lastUsedAt,
  }: UpsertDepositL1WalletContactParams,
): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

  const provider = walletProvider?.trim() || UNKNOWN_PROVIDER
  const displayName = walletName?.trim() || UNLABELED_L1_NAME
  const imageUrl = walletImageUrl ?? undefined

  await bestEffort(
    "unknown",
    contacts.upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider,
      walletId: walletId ?? undefined,
      walletName: displayName,
      imageUrl,
      provenance: "deposit-attested",
      avatar: imageUrl ? { type: "image", url: imageUrl } : undefined,
      lastUsedAt,
    }),
  )
}

export interface UpsertSavedL1WalletContactParams {
  address: string
  name?: string | null
  /** A real slug keeps the row apart from user-typed recipients; defaults to `"manual"`. */
  provider?: string
  lastUsedAt?: number
}

/** Persist a withdrawal recipient so it reappears as an L1 contact. */
export async function upsertSavedL1WalletContact(
  contacts: Pick<Contacts, "upsertL1WalletContact">,
  { address, name, provider = "manual", lastUsedAt }: UpsertSavedL1WalletContactParams,
): Promise<void> {
  if (!isAddress(address) || isZeroAddress(address)) return

  const labeled = isUserLabel(name)
  const displayName = labeled ? name!.trim() : UNLABELED_L1_NAME

  await bestEffort(
    "unknown",
    contacts.upsertL1WalletContact({
      name: displayName,
      address: address as Address,
      provider,
      walletName: displayName,
      provenance: "saved-recipient",
      userLabeled: labeled || undefined,
      lastUsedAt,
    }),
  )
}

const unnamedL1 = (entry: Contact): boolean =>
  !!entry.l1Wallet && !entry.l1Wallet.deletedAt && !isUserLabel(entry.name)

/**
 * Names each unlabeled L1 contact (stored as the placeholder, so shown by its address) after its
 * ENS primary name, on each change of the book. A label the user typed is never replaced. A failed
 * write runs again after 1 s, doubling to a minute.
 */
export function ensContactNames(
  contacts: Pick<Contacts, "view" | "nameUnlabeledL1Contact">,
  names: EnsNames,
): Task {
  return task("ensContactNames", {
    needs: {},
    on: { book: contacts.view },
    every: "once",
    backoff: { baseMs: 1_000, maxMs: 60_000 },
    run: async ({ book: { records, loaded } }) => {
      if (!loaded) return
      await Promise.all(
        records.filter(unnamedL1).map(async ({ address, l1Wallet }) => {
          const name = await bestEffort("unknown", names(address as Address).read())
          if (!name) return
          await contacts.nameUnlabeledL1Contact({ address, provider: l1Wallet!.provider }, name)
        }),
      )
    },
  })
}

export interface UpdateSavedL1WalletContactParams {
  /** Identity of the row being edited. */
  originalAddress: string
  provider: string
  /** New values. An empty/placeholder name clears back to `UNLABELED_L1_NAME`. */
  address: string
  name?: string | null
}

/**
 * User edit of an L1 wallet row (label and/or address). The book records replaced addresses so
 * the old address stops surfacing under "Recent", and creates a saved-recipient row when the
 * edited row was deposit-history-only. Unlike the upsert helpers this throws on failure (invalid
 * address, address collision) so the caller can surface the error.
 */
export async function updateSavedL1WalletContact(
  contacts: Pick<Contacts, "updateL1WalletContact">,
  { originalAddress, provider, address, name }: UpdateSavedL1WalletContactParams,
): Promise<Contact> {
  if (!isAddress(address) || isZeroAddress(address)) {
    throw new WalletError("unknown", "Invalid address")
  }
  return contacts.updateL1WalletContact({ originalAddress, provider, address, name: name ?? "" })
}

const SYNCED_L1_HISTORY_PREFIX = "acct/l1HistoryContacts/"

const lower = (value: string) => value.toLowerCase()

const validL1Address = (address: string | undefined): Address | undefined =>
  address && isAddress(address) && !isZeroAddress(address) ? getAddress(address) : undefined

export interface L1HistorySources {
  deposits: RecordSet<SipaDeposit>
  bridgeIns: Loaded<BridgeInRecord>
  withdrawals: Loaded<WithdrawalRecord>
  moves: RecordSet<MoveRecord>
  /** `withdrawalRescan` completed so rebuilt burns are in `withdrawals` before deposits sync. */
  withdrawalsRescanned: boolean
  /** Both `sipaScan` and `replayMoves` (+ `withdrawalRescan`) completed without relying on boot timeouts. */
  replayed: boolean
  /** Whether the profile inspects deposit funding txs for bridge fills. */
  readsFills: boolean
}

export interface L1HistoryContact {
  /** Persisted marker key under `acct/l1HistoryContacts/` so each record is synced once. */
  key: string
  input: UpsertL1WalletContactInput
}

/**
 * L1 wallet contacts implied by synced history: confirmed non-bridge deposit funders, bridge-in
 * depositors, and rebuilt L1 withdrawal recipients. Excludes bridge solvers, direct/intent/burn-
 * funded deposits, Savings/Invest moves, internal/own-SIPA burns, and failed withdrawals.
 */
export function selectL1HistoryContacts(sources: L1HistorySources): L1HistoryContact[] {
  const { deposits, bridgeIns, withdrawals, moves, withdrawalsRescanned, replayed, readsFills } =
    sources
  const results: L1HistoryContact[] = []

  const depositsReady =
    withdrawalsRescanned &&
    deposits.loaded &&
    !deposits.failed &&
    bridgeIns.hydrated &&
    withdrawals.hydrated
  if (depositsReady) {
    // Any non-failed burn targeting a SIPA funded it from a protocol contract, not a user wallet.
    const burnFundedSipas = new Set(
      withdrawals.records.filter((r) => r.phase !== "failed").map((r) => lower(r.recipient)),
    )

    for (const deposit of deposits.records) {
      // Skip direct migration deposits and intent SIPAs (registration/add-passkey), which can be
      // funded by protocol contracts or bridge fills outside `bridgeInRebuild`.
      if (deposit.direct || deposit.intent) continue
      if (burnFundedSipas.has(lower(deposit.sipaAddress))) continue
      if (bridgeInPaying(bridgeIns.records, deposit.sipaAddress)) continue
      const address = deposit.fundingFromAddress
        ? validL1Address(depositFunder(deposit, readsFills))
        : undefined
      if (!address) continue
      results.push({
        key: `deposit:${lower(deposit.sipaAddress)}`,
        input: {
          name: UNLABELED_L1_NAME,
          address,
          provider: UNKNOWN_PROVIDER,
          provenance: "deposit-attested",
          lastUsedAt: deposit.startTime,
        },
      })
    }

    for (const record of bridgeIns.records) {
      if (record.pays) continue
      if (record.status !== "pending" && record.status !== "filled") continue
      const address = validL1Address(record.depositor)
      if (!address) continue
      results.push({
        key: `bridgeIn:${record.id}`,
        input: {
          name: UNLABELED_L1_NAME,
          address,
          provider: UNKNOWN_PROVIDER,
          provenance: "deposit-attested",
          lastUsedAt: record.startTime,
        },
      })
    }
  }

  const withdrawalsReady =
    replayed &&
    deposits.loaded &&
    !deposits.failed &&
    withdrawals.hydrated &&
    moves.loaded &&
    !moves.failed
  if (withdrawalsReady) {
    const ownSipas = new Set(deposits.records.map((d) => lower(d.sipaAddress)))
    const moveBurns = new Set<string>()
    for (const move of moves.records) {
      if (move.phase === "dropped") continue
      const burn = burnForMove(move, withdrawals.records)
      if (burn) moveBurns.add(burn.localId)
    }

    for (const record of withdrawals.records) {
      if (!record.rebuilt) continue
      if (record.phase === "failed" || !record.l2TxHash) continue
      if (record.skyMove || record.vaultMove || moveBurns.has(record.localId)) continue
      if (record.intent !== undefined || ownSipas.has(lower(record.recipient))) continue
      const address = validL1Address(withdrawalRecipients(record).final)
      if (!address) continue
      results.push({
        key: `withdrawal:${lower(record.l2TxHash)}`,
        input: {
          name: UNLABELED_L1_NAME,
          address,
          provider: "manual",
          provenance: "saved-recipient",
          lastUsedAt: record.startTime,
        },
      })
    }
  }

  return results
}

export interface L1HistoryContactsDeps {
  db: Pick<Database, "getMany" | "write">
  contacts: Pick<Contacts, "ready" | "upsertL1WalletContacts">
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>
  bridgeIns: ReadonlyStore<Loaded<BridgeInRecord>>
  withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>>
  moves: ReadonlyStore<RecordSet<MoveRecord>>
  /** `withdrawalRescan` completed so rebuilt burns are in `withdrawals` before deposits sync. */
  withdrawalsRescanned: ReadonlyStore<boolean>
  /** Both `sipaScan` and `replayMoves` (+ `withdrawalRescan`) completed without relying on boot timeouts. */
  replayed: ReadonlyStore<boolean>
  /** Whether the profile inspects deposit funding txs for bridge fills. */
  readsFills: boolean
}

/**
 * Adds L1 wallets discovered from synced deposits, bridge-ins and rebuilt withdrawals to the
 * contact book, once per source record. Existing user aliases and wallet names win on merge;
 * removed or replaced addresses are not resurrected by past records.
 */
export function l1HistoryContacts(deps: L1HistoryContactsDeps): Task {
  return task("l1HistoryContacts", {
    needs: {},
    on: {
      deposits: deps.deposits,
      bridgeIns: deps.bridgeIns,
      withdrawals: deps.withdrawals,
      moves: deps.moves,
      withdrawalsRescanned: deps.withdrawalsRescanned,
      replayed: deps.replayed,
    },
    every: "once",
    backoff: { baseMs: 1_000, maxMs: 60_000 },
    run: async ({
      deposits,
      bridgeIns,
      withdrawals,
      moves,
      withdrawalsRescanned,
      replayed,
      signal,
    }) => {
      const candidates = selectL1HistoryContacts({
        deposits,
        bridgeIns,
        withdrawals,
        moves,
        withdrawalsRescanned,
        replayed,
        readsFills: deps.readsFills,
      })
      if (candidates.length === 0) return
      const seen = await deps.db.getMany(
        candidates.map((c) => `${SYNCED_L1_HISTORY_PREFIX}${c.key}`),
      )
      const fresh = candidates.filter((_, i) => seen[i] === undefined)
      if (fresh.length === 0 || signal.aborted) return
      await deps.contacts.ready
      if (signal.aborted) return
      await deps.db.write(async (w) => {
        await deps.contacts.upsertL1WalletContacts(
          fresh.map((c) => c.input),
          w,
        )
        for (const c of fresh) w.put(`${SYNCED_L1_HISTORY_PREFIX}${c.key}`, "1")
      })
    },
  })
}
