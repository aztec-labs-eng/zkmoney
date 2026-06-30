/**
 * buildRecentWithdrawWallets — pure derivation of the withdraw recipient
 * picker's "Recent" list.
 *
 * Merges saved L1-wallet contacts with attested deposit wallets, dedupes by
 * `provider:address`, drops zero-address (mint / faucet) entries, sorts
 * most-recent-first, and caps at 5. Shared by the Home tab and the Send
 * landing (PaymentLandingScreen) so both top-level withdraw entry points show
 * an identical Recent list — the logic used to live inline in
 * `app/(tabs)/index.tsx` and was duplicated when the Send landing started
 * mounting its own in-page `WithdrawFlowNative`.
 */

import { isZeroAddress, type Contact, type DepositRecord } from "@obsidion/front-core"
import type { NativeOnchainWithdrawRecentWallet } from "../../../modules/native-ui"

export function buildRecentWithdrawWallets(
  l1WalletContacts: Contact[],
  visibleDeposits: DepositRecord[],
): NativeOnchainWithdrawRecentWallet[] {
  const byAddress = new Map<string, NativeOnchainWithdrawRecentWallet & { startTime: number }>()

  for (const contact of l1WalletContacts) {
    // Skip any stale zero-address (mint) contact — a faucet drip is not a
    // routable withdrawal recipient.
    if (!contact.address || isZeroAddress(contact.address)) continue
    const provider = contact.l1Wallet?.provider ?? "unknown"
    const key = `${provider}:${contact.address.toLowerCase()}`
    byAddress.set(key, {
      id: key,
      address: contact.address,
      alias: contact.name || contact.l1Wallet?.walletName || "",
      imageUrl: contact.avatar?.url ?? contact.l1Wallet?.imageUrl,
      provenance: contact.l1Wallet?.provenance ?? "saved-recipient",
      startTime: contact.l1Wallet?.lastUsedAt ?? 0,
    })
  }

  for (const deposit of visibleDeposits) {
    // A mint-funded deposit's walletAddress is the zero address — not a
    // routable withdrawal recipient, so keep it out of the recents.
    if (!deposit.walletAddress || isZeroAddress(deposit.walletAddress)) continue
    const provider = deposit.walletProvider ?? "unknown"
    const key = `${provider}:${deposit.walletAddress.toLowerCase()}`
    const existing = byAddress.get(key)
    if (existing && existing.startTime >= deposit.startTime) continue
    byAddress.set(key, {
      id: key,
      address: deposit.walletAddress,
      alias: deposit.walletName || "",
      imageUrl: deposit.walletImageUrl,
      provenance: "deposit-attested",
      startTime: deposit.startTime,
    })
  }

  return Array.from(byAddress.values())
    .sort((a, b) => b.startTime - a.startTime)
    .slice(0, 5)
    .map((wallet) => ({
      id: wallet.id,
      address: wallet.address,
      alias: wallet.alias,
      imageUrl: wallet.imageUrl,
      provenance: wallet.provenance,
    }))
}
