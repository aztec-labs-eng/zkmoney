/**
 * groupBridgeHistory — `(provider, address)`-keyed grouping for the bridge feed
 * (SIPA deposits + L2→L1 withdrawals).
 *
 * SIPA deposits live in the reserved `sipa` provider namespace and thread under
 * the recipient's own identity, labeled by the newest resolved name when one
 * exists. Withdrawals key by `${walletProvider}:${recipientLower}` so the same
 * L1 address linked from two providers produces two threads; records with a
 * missing/`unknown` provider group under `unknown:<addressLower>`.
 *
 * Withdrawal group label / provenance precedence (strongest wins):
 *   1. `deposit-attested` — the recipient is a wallet the user proved control of
 *      by depositing from it (`WithdrawalRecord.recipientProvenance`).
 *   2. User-entered alias — `WithdrawalRecord.recipientAlias`, most recent wins.
 *   3. Truncated hex fallback (0xABCD…WXYZ).
 */

import type { ActivityItem, BridgeActivityItem } from "./BridgeActivityFeed"
import { isBridgeActivityItem, itemWalletAddress, itemWalletProvider } from "./BridgeActivityFeed"

export type GroupProvenance = "deposit-attested" | "saved-recipient" | "sipa-recipient"

export interface BridgeGroup {
  /** Stable key: `${provider}:${addressLower}`. */
  key: string
  /** Provider slug (the reserved `sipa` namespace, a wallet provider, or "unknown"). */
  provider: string
  /** Checksum-preserved address as present on the newest record. */
  walletAddress: string
  /** Preferred display label (resolved name / alias → truncated hex). */
  label: string
  /** Optional icon URL — unused today, kept for future sources. */
  walletImageUrl?: string
  /** Provenance of the group's identity. */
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
  // only SIPA items: the recipient's own deposit thread, labeled by the newest
  // resolved name when one exists (self-initiated flow), else the truncated
  // recipient identity that is already the default.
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

  // Withdrawal groups. Any deposit-attested recipient promotes provenance.
  for (const item of group.items) {
    if (item.kind === "bridge.withdrawal" && item.record.recipientProvenance === "deposit-attested") {
      group.provenance = "deposit-attested"
      break
    }
  }

  // Label: the newest withdrawal with a user alias wins; otherwise the
  // truncated hex fallback (already the default) stands.
  for (const item of group.items) {
    if (item.kind === "bridge.withdrawal" && item.record.recipientAlias) {
      group.label = item.record.recipientAlias
      return
    }
  }
}

function primaryAddress(item: BridgeActivityItem): string {
  if (item.kind === "bridge.sipaDeposit") return item.record.recipientL2Address
  return item.record.recipient
}

function truncate(addr: string): string {
  if (!addr) return "Unknown"
  if (addr.length <= 10) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}
