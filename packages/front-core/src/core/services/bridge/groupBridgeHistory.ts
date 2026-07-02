/**
 * groupBridgeHistory — `(provider, address)`-keyed grouping for the merged
 * deposit + withdrawal feed.
 *
 * Keys by `${provider}:${addressLower}` so that the same L1 address linked
 * from two providers (e.g. Rainbow and MetaMask) produces two distinct
 * threads, matching the wallet-counterparty identity model. Records whose
 * `walletProvider` is missing (pre-bridge.migration.v1) or `"unknown"`
 * group together under the `unknown:<addressLower>` key, which the
 * thread-upgrade rule on WC handshake later promotes to the real provider.
 *
 * Group label / provenance precedence (strongest wins):
 *   1. Deposit-attested walletName — the user proved control of this L1 address
 *      by depositing from a connected wallet. Comes from DepositRecord.walletName.
 *   2. User-entered alias — from WithdrawalRecord.recipientAlias on any
 *      saved-recipient record in the group. Most recent wins.
 *   3. Truncated hex fallback (0xABCD…WXYZ).
 */

import type { ActivityItem, BridgeActivityItem } from "./BridgeActivityFeed"
import { isBridgeActivityItem, itemWalletAddress, itemWalletProvider } from "./BridgeActivityFeed"

export type GroupProvenance = "deposit-attested" | "saved-recipient" | "sipa-recipient"

export interface BridgeGroup {
  /** Stable key: `${provider}:${addressLower}`. */
  key: string
  /** Provider slug (e.g. "rainbow", "metamask", "unknown"). */
  provider: string
  /** Checksum-preserved address as present on the strongest-provenance record. */
  walletAddress: string
  /** Preferred display label (deposit walletName → alias → truncated hex). */
  label: string
  /** Optional icon URL from the deposit-attested source, if any. */
  walletImageUrl?: string
  /** Strongest provenance present in the group. */
  provenance: GroupProvenance
  /** Members, newest-first by startTime. */
  items: BridgeActivityItem[]
  /** startTime of the newest member — use to sort groups against each other. */
  startTime: number
}

const UNKNOWN_ADDRESS_KEY = "unknown"

/** Build the composite group key the way `groupBridgeHistory` does, so callers
 *  doing `groups.find((g) => g.key === bridgeGroupKey(provider, address))`
 *  share one normalisation. */
export function bridgeGroupKey(provider: string, address: string): string {
  return `${provider || "unknown"}:${address.toLowerCase() || UNKNOWN_ADDRESS_KEY}`
}

export function groupBridgeHistory(items: ActivityItem[]): BridgeGroup[] {
  const groups = new Map<string, BridgeGroup>()

  for (const item of items.filter(isBridgeActivityItem)) {
    const provider = itemWalletProvider(item)
    const address = itemWalletAddress(item) || UNKNOWN_ADDRESS_KEY
    const key = bridgeGroupKey(provider, address)
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        provider,
        walletAddress: primaryAddress(item),
        label: truncate(primaryAddress(item)),
        provenance: "saved-recipient",
        items: [],
        startTime: 0,
      }
      groups.set(key, group)
    }
    group.items.push(item)
  }

  for (const group of groups.values()) {
    group.items.sort((a, b) => b.record.startTime - a.record.startTime)
    group.startTime = group.items[0]?.record.startTime ?? 0
    applyLabelPrecedence(group)
  }

  return Array.from(groups.values()).sort((a, b) => b.startTime - a.startTime)
}

function applyLabelPrecedence(group: BridgeGroup): void {
  // SIPA groups are keyed under the reserved `sipa` provider, so they contain
  // only SIPA items: the group is the recipient's own deposit thread, labeled
  // by the newest resolved name when one exists (self-initiated flow), else
  // the truncated recipient identity that is already the default.
  if (group.provider === "sipa") {
    group.provenance = "sipa-recipient"
    for (const item of group.items) {
      if (item.kind === "bridge.sipaDeposit" && item.record.resolvedName) {
        group.label = item.record.resolvedName
        return
      }
    }
    return
  }

  // Pass 1: any deposit with a walletName → deposit-attested, take the newest.
  for (const item of group.items) {
    if (item.kind === "bridge.deposit" && item.record.walletName) {
      group.provenance = "deposit-attested"
      group.label = item.record.walletName
      group.walletAddress = item.record.walletAddress || group.walletAddress
      group.walletImageUrl = item.record.walletImageUrl ?? group.walletImageUrl
      return
    }
    // Even a deposit without a walletName promotes provenance — the user did
    // prove control by depositing from this address.
    if (item.kind === "bridge.deposit") {
      group.provenance = "deposit-attested"
    }
  }

  // Pass 2: fall through to a user alias from the newest withdrawal that has one.
  for (const item of group.items) {
    if (item.kind === "bridge.withdrawal" && item.record.recipientAlias) {
      group.label = item.record.recipientAlias
      // Provenance stays whatever Pass 1 set (may still be deposit-attested
      // if there's a deposit without a walletName; otherwise saved-recipient).
      return
    }
  }

  // Pass 3: truncated hex fallback is already the default group.label, nothing to do.
}

function primaryAddress(item: BridgeActivityItem): string {
  if (item.kind === "bridge.deposit") return item.record.walletAddress
  if (item.kind === "bridge.sipaDeposit") return item.record.recipientL2Address
  return item.record.recipient
}

function truncate(addr: string): string {
  if (!addr) return "Unknown"
  if (addr.length <= 10) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}
