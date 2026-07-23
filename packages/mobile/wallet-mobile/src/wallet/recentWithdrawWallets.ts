import type { Contact, SIPADepositRecord } from "@obsidion/front-core"

import type { NativeOnchainWithdrawRecentWallet } from "../../modules/native-ui"

// Only the fields the derivation reads — lets callers pass the full records and
// tests pass minimal fixtures.
type RecentWalletContact = Pick<Contact, "address" | "name" | "avatar" | "l1Wallet">
type RecentWalletDeposit = Pick<
  SIPADepositRecord,
  "walletAddress" | "walletProvider" | "walletName" | "walletImageUrl" | "startTime"
>

/**
 * Recent recipients for the "Send to L1" quick-pick. You withdraw back to a
 * wallet you funded from, so the candidates are the L1 wallets you've deposited
 * from (attested at send time) plus saved L1 contacts. Deduped per
 * (provider, address) keeping the most recent, newest-first, capped at 5.
 */
export function deriveRecentWithdrawWallets(
  l1WalletContacts: RecentWalletContact[],
  sipaRecords: RecentWalletDeposit[],
): NativeOnchainWithdrawRecentWallet[] {
  const byAddress = new Map<string, NativeOnchainWithdrawRecentWallet & { startTime: number }>()

  // Addresses edited away by the user (ContactL1Wallet.replacedAddresses,
  // lowercased). Deposit records are immutable history, so without this an
  // address edit would resurrect the old address as a ghost row.
  const replacedAddresses = new Set<string>()
  // Addresses removed by the user (ContactL1Wallet.deletedAt tombstones),
  // lowercased → removal time. Deposit echoes at or before the removal stay
  // suppressed; a NEWER deposit legitimately revives the wallet.
  const deletedAddresses = new Map<string, number>()
  for (const contact of l1WalletContacts) {
    for (const address of contact.l1Wallet?.replacedAddresses ?? []) {
      replacedAddresses.add(address.toLowerCase())
    }
    const deletedAt = contact.l1Wallet?.deletedAt
    if (deletedAt !== undefined && contact.address) {
      const key = contact.address.toLowerCase()
      deletedAddresses.set(key, Math.max(deletedAddresses.get(key) ?? 0, deletedAt))
    }
  }

  for (const contact of l1WalletContacts) {
    if (!contact.address) continue
    if (contact.l1Wallet?.deletedAt !== undefined) continue
    const provider = contact.l1Wallet?.provider ?? "unknown"
    const key = `${provider}:${contact.address.toLowerCase()}`
    byAddress.set(key, {
      id: key,
      address: contact.address,
      provider,
      alias: contact.name || contact.l1Wallet?.walletName || "",
      imageUrl: contact.avatar?.url ?? contact.l1Wallet?.imageUrl,
      provenance: contact.l1Wallet?.provenance ?? "saved-recipient",
      startTime: contact.l1Wallet?.lastUsedAt ?? 0,
    })
  }

  // SIPA deposits attest the funding wallet (identity stamped at send time);
  // third-party deposits carry no wallet and are skipped. A deposit overrides a
  // same-key contact only when it is more recent.
  for (const record of sipaRecords) {
    if (!record.walletAddress) continue
    const recordAddress = record.walletAddress.toLowerCase()
    if (replacedAddresses.has(recordAddress)) continue
    const deletedAt = deletedAddresses.get(recordAddress)
    if (deletedAt !== undefined && record.startTime <= deletedAt) continue
    const provider = record.walletProvider ?? "unknown"
    const key = `${provider}:${recordAddress}`
    const existing = byAddress.get(key)
    if (existing && existing.startTime >= record.startTime) continue
    byAddress.set(key, {
      id: key,
      address: record.walletAddress,
      provider,
      alias: record.walletName || "",
      imageUrl: record.walletImageUrl,
      provenance: "deposit-attested",
      startTime: record.startTime,
    })
  }

  return Array.from(byAddress.values())
    .sort((a, b) => b.startTime - a.startTime)
    .slice(0, 5)
    .map((wallet) => ({
      id: wallet.id,
      address: wallet.address,
      provider: wallet.provider,
      alias: wallet.alias,
      imageUrl: wallet.imageUrl,
      provenance: wallet.provenance,
    }))
}
