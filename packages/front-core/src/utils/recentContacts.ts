import { QueueStatus } from "@obsidion/core/constants"
import type { ContactRow } from "../hooks/useContactsDirectory"
import type { Transaction } from "../types/transactions"
import type { PaymentRequest } from "../core/storages/RequestStorage"
import {
  isUnfundedSipaDeposit,
  type SIPADepositRecord,
} from "../core/services/deposits/SIPADepositStore"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import { normalizeTag } from "./normalizeTag"

export interface ContactActivitySources {
  transactions?: readonly Transaction[]
  requests?: readonly PaymentRequest[]
  sipaDeposits?: readonly SIPADepositRecord[]
  withdrawals?: readonly WithdrawalRecord[]
}

/** Latest initiated interaction, using the same persisted clocks as contact history. */
export function recentContacts(
  contacts: readonly ContactRow[],
  sources: ContactActivitySources,
  limit = 3,
): ContactRow[] {
  const times = new Map<string, number>()
  const record = (matches: (contact: ContactRow) => boolean, timestamp: number) => {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return
    for (const contact of contacts) {
      if (matches(contact)) times.set(contact.id, Math.max(times.get(contact.id) ?? 0, timestamp))
    }
  }
  const l2Matches = (identity: string | undefined) => (contact: ContactRow) => {
    if (!identity || contact.addressKind !== "aztec-l2") return false
    return /^0x/i.test(identity)
      ? contact.address.toLowerCase() === identity.toLowerCase()
      : !!normalizeTag(identity) && normalizeTag(contact.tag) === normalizeTag(identity)
  }
  const l1Matches =
    (address: string | undefined, provider: string | undefined) => (contact: ContactRow) =>
      !!address &&
      contact.addressKind === "ethereum-l1" &&
      contact.address.toLowerCase() === address.toLowerCase() &&
      (contact.provider ?? "unknown") === (provider ?? "unknown")

  for (const tx of sources.transactions ?? []) {
    if (!("token" in tx) || !tx.token || (tx.action !== "send" && tx.action !== "receive")) continue
    if (tx.detailedStatus === QueueStatus.CANCELLED && !tx.txHash) continue
    const identity =
      tx.action === "send" ? tx.to : ("senderL2Address" in tx && tx.senderL2Address) || tx.from
    record(l2Matches(identity), tx.timestamp)
  }
  for (const request of sources.requests ?? []) {
    if (request.kind === "link" || request.status === "cancelled") continue
    record(l2Matches(request.contactTag), request.createdAt)
  }
  for (const deposit of sources.sipaDeposits ?? []) {
    if (isUnfundedSipaDeposit(deposit)) continue
    record(l1Matches(deposit.walletAddress, deposit.walletProvider), deposit.startTime)
  }
  for (const withdrawal of sources.withdrawals ?? []) {
    record(l1Matches(withdrawal.recipient, withdrawal.walletProvider), withdrawal.startTime)
  }

  return [...new Map(contacts.map((contact) => [contact.id, contact])).values()]
    .filter((contact) => times.has(contact.id))
    .sort((a, b) => times.get(b.id)! - times.get(a.id)! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, Math.max(0, Math.floor(limit)))
}
