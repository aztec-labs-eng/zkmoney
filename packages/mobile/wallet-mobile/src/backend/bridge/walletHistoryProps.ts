/**
 * Shared builder for the `WalletHistoryContentView` props bundle.
 *
 * Previously duplicated across `app/(tabs)/activity.tsx` and
 * `src/hooks/useDepositFlow.ts` with drifting fallback semantics. Both
 * callers do the same three things: look up the merged bridge group for a
 * target L1 address, reverse the member list for oldest-first chat display,
 * and map each member to the Swift `WalletHistoryTransaction` shape. The
 * only real variance is the fallback chain when the group is missing fields
 * — deposit flow carries a live `DepositRecord` + wallet-connect state,
 * while the activity tab has only the wallet-connect state. `walletContext`
 * here lets each caller pass just what it has.
 */

import { bridgeGroupKey, groupBridgeHistory, type BridgeGroup } from "./groupBridgeHistory"
import type { BridgeItem } from "./BridgeActivityFeed"
import {
  depositRecordToTransaction,
  withdrawalRecordToTransaction,
  truncateAddress,
} from "../../utils/deposit/depositFlowHelpers"
import type { WalletHistoryTransaction } from "../../../modules/native-ui"

export interface WalletContext {
  /** Display name (e.g. Coinbase Wallet, MetaMask). */
  walletName?: string
  /** Full L1 address (not truncated). */
  walletAddress?: string
  /** Wallet icon URL. */
  walletImageUrl?: string
}

export interface WalletHistoryPropsInput {
  /** Lowercased L1 address the user tapped through to. */
  targetAddressLower: string
  /** Provider slug for the wallet the user tapped. Defaults to "unknown" when
   *  the entry path doesn't carry a provider (e.g. activity-tab tap on a
   *  legacy row). The composite group key is `${provider}:${addressLower}`. */
  targetProvider: string
  /** Latest merged feed snapshot. */
  feedItems: BridgeItem[]
  /**
   * Optional pre-store fallback: if the user is mid-deposit before any
   * record has landed, the deposit flow passes a synthetic BridgeItem here
   * so the chat renders something. The activity tab never supplies this.
   */
  fallbackMembers?: BridgeItem[]
  /** Wallet-connect snapshot for the final fallback chain. */
  walletContext?: WalletContext
}

export interface WalletHistoryProps {
  walletName: string
  /** Truncated (e.g. 0x1234…abcd) — for display. */
  walletAddressDisplay: string
  /** Full address — for linking / copy. */
  walletAddressFull: string
  walletImageUrl?: string
  transactions: WalletHistoryTransaction[]
}

function memberToTransaction(item: BridgeItem): WalletHistoryTransaction {
  return item.kind === "deposit"
    ? depositRecordToTransaction(item.record)
    : withdrawalRecordToTransaction(item.record)
}

function resolveGroup(
  feedItems: BridgeItem[],
  targetProvider: string,
  targetAddressLower: string,
): BridgeGroup | undefined {
  const groups = groupBridgeHistory(feedItems)
  const key = bridgeGroupKey(targetProvider, targetAddressLower)
  return groups.find((g) => g.key === key)
}

/**
 * Build the props bundle the Swift `WalletHistoryContentView` expects.
 * Returns `null` when neither a group nor a fallback exists — callers
 * render nothing in that case.
 */
export function buildWalletHistoryProps(
  input: WalletHistoryPropsInput,
): WalletHistoryProps | null {
  const { targetAddressLower, targetProvider, feedItems, fallbackMembers, walletContext } = input
  const group = resolveGroup(feedItems, targetProvider, targetAddressLower)

  // Newest-first from the aggregator → reverse for oldest-first chat display.
  const members: BridgeItem[] = group
    ? [...group.items].reverse()
    : fallbackMembers ?? []

  if (members.length === 0 && !group) return null

  const walletAddressFull = group?.walletAddress ?? walletContext?.walletAddress ?? ""
  const walletName =
    group?.label ?? walletContext?.walletName ?? (walletAddressFull ? "Wallet" : "Wallet")
  const walletImageUrl = group?.walletImageUrl ?? walletContext?.walletImageUrl

  return {
    walletName,
    walletAddressDisplay: walletAddressFull ? truncateAddress(walletAddressFull) : "",
    walletAddressFull,
    walletImageUrl,
    transactions: members.map(memberToTransaction),
  }
}
