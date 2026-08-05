import type { AssetKind, RecoverableAsset } from "../domain"
import {
  NOTE_STATUS_LABELS,
  PAYLINK_STATUS_LABELS,
  STUCK_STATE_LABELS,
  WITHDRAWAL_STATE_LABELS,
  formatAmount,
} from "../domain"

export const KIND_LABELS: Record<AssetKind, string> = {
  deposit: "Deposit",
  withdrawal: "Withdrawal",
  balance: "Balance",
  paylink: "Paylink",
}

export const KIND_TAB_PATHS: Record<AssetKind, string> = {
  deposit: "/deposits",
  withdrawal: "/withdrawals",
  balance: "/balances",
  paylink: "/paylinks",
}

export function assetTitle(asset: RecoverableAsset): string {
  return `${KIND_LABELS[asset.kind]} · ${formatAmount(asset.amount, asset.tokenSymbol)}`
}

export function assetStatusLabel(asset: RecoverableAsset): string {
  switch (asset.kind) {
    case "deposit":
      return STUCK_STATE_LABELS[asset.stuckState]
    case "withdrawal":
      return WITHDRAWAL_STATE_LABELS[asset.state]
    case "balance":
      return `${NOTE_STATUS_LABELS[asset.noteStatus]} · ${asset.noteCount} notes`
    case "paylink":
      return `${asset.role === "creator" ? "Created by you" : "Sent to you"} · ${
        PAYLINK_STATUS_LABELS[asset.status]
      }`
  }
}

/** Where clicking the asset lands: detail route, or the list with the item preselected. */
export function assetDetailPath(asset: RecoverableAsset): string {
  switch (asset.kind) {
    case "deposit":
      return `/deposits/${asset.id}`
    case "withdrawal":
      return `/withdrawals/${asset.id}`
    case "balance":
      return `/balances?item=${asset.id}`
    case "paylink":
      return `/paylinks?item=${asset.id}`
  }
}
