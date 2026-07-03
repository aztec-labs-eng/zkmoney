/**
 * groupBridgeHistory — `(provider, address)`-keyed grouping for the bridge
 * feed. Since the legacy deposit + withdrawal stacks were removed, SIPA
 * deposits are the only bridge source: every group lives in the reserved
 * `sipa` provider namespace and is the recipient's own deposit thread,
 * labeled by the newest resolved name when one exists (self-initiated flow),
 * else the truncated recipient identity. The `(provider, address)` key shape
 * and the provenance field survive so non-bridge sources can slot in without
 * consumers re-learning the model.
 */

import type { ActivityItem, BridgeActivityItem } from "./BridgeActivityFeed"
import { isBridgeActivityItem, itemWalletAddress, itemWalletProvider } from "./BridgeActivityFeed"

export type GroupProvenance = "sipa-recipient"

export interface BridgeGroup {
  /** Stable key: `${provider}:${addressLower}`. */
  key: string
  /** Provider slug (the reserved `sipa` namespace for SIPA groups). */
  provider: string
  /** Checksum-preserved address as present on the newest record. */
  walletAddress: string
  /** Preferred display label (resolved name → truncated hex). */
  label: string
  /** Optional icon URL — unused by SIPA groups, kept for future sources. */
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
        walletAddress: item.record.recipientL2Address,
        label: truncate(item.record.recipientL2Address),
        provenance: "sipa-recipient",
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
    for (const item of group.items) {
      if (item.record.resolvedName) {
        group.label = item.record.resolvedName
        break
      }
    }
  }

  return Array.from(groups.values()).sort((a, b) => b.startTime - a.startTime)
}

function truncate(addr: string): string {
  if (!addr) return "Unknown"
  if (addr.length <= 10) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}
