/**
 * groupBridgeHistory — Address-keyed grouping for the merged deposit +
 * withdrawal feed.
 *
 * Keys strictly by lowercased L1 address (no provider discriminator). A
 * deposit from Rainbow to 0xABC and a withdrawal to 0xABC collapse into one
 * group — which is the shape the Figma's per-linked-wallet detail screen
 * expects. Contrast with `groupDeposits.ts` which keys on
 * `(walletName, walletAddress)` and is kept for legacy deposit-only callers.
 *
 * Group label / provenance precedence (strongest wins):
 *   1. Deposit-attested walletName — the user proved control of this L1 address
 *      by depositing from a connected wallet. Comes from DepositRecord.walletName.
 *   2. User-entered alias — from WithdrawalRecord.recipientAlias on any
 *      saved-recipient record in the group. Most recent wins.
 *   3. Truncated hex fallback (0xABCD…WXYZ).
 */

import type { BridgeItem } from "./BridgeActivityFeed"
import { itemWalletAddress } from "./BridgeActivityFeed"

export type GroupProvenance = "deposit-attested" | "saved-recipient"

export interface BridgeGroup {
  /** Stable key: lowercased L1 address. */
  key: string
  /** Checksum-preserved address as present on the strongest-provenance record. */
  walletAddress: string
  /** Preferred display label (deposit walletName → alias → truncated hex). */
  label: string
  /** Optional icon URL from the deposit-attested source, if any. */
  walletImageUrl?: string
  /** Strongest provenance present in the group. */
  provenance: GroupProvenance
  /** Members, newest-first by startTime. */
  items: BridgeItem[]
  /** startTime of the newest member — use to sort groups against each other. */
  startTime: number
}

const UNKNOWN_KEY = "unknown"

export function groupBridgeHistory(items: BridgeItem[]): BridgeGroup[] {
  const groups = new Map<string, BridgeGroup>()

  for (const item of items) {
    const key = itemWalletAddress(item) || UNKNOWN_KEY
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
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
  // Pass 1: any deposit with a walletName → deposit-attested, take the newest.
  for (const item of group.items) {
    if (item.kind === "deposit" && item.record.walletName) {
      group.provenance = "deposit-attested"
      group.label = item.record.walletName
      group.walletAddress = item.record.walletAddress || group.walletAddress
      group.walletImageUrl = item.record.walletImageUrl ?? group.walletImageUrl
      return
    }
    // Even a deposit without a walletName promotes provenance — the user did
    // prove control by depositing from this address.
    if (item.kind === "deposit") {
      group.provenance = "deposit-attested"
    }
  }

  // Pass 2: fall through to a user alias from the newest withdrawal that has one.
  for (const item of group.items) {
    if (item.kind === "withdrawal" && item.record.recipientAlias) {
      group.label = item.record.recipientAlias
      // Provenance stays whatever Pass 1 set (may still be deposit-attested
      // if there's a deposit without a walletName; otherwise saved-recipient).
      return
    }
  }

  // Pass 3: truncated hex fallback is already the default group.label, nothing to do.
}

function primaryAddress(item: BridgeItem): string {
  return item.kind === "deposit" ? item.record.walletAddress : item.record.recipient
}

function truncate(addr: string): string {
  if (!addr) return "Unknown"
  if (addr.length <= 10) return addr
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`
}
