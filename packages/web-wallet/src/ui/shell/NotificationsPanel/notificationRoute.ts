import type { NotificationEntry, Session, SpotAsset } from "@obsidion/front-core"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import { pendingTicketRegistration } from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/notifications/notifications.copy"
import {
  notificationText,
  type ClaimSources,
} from "@obsidion/wallet-features/flows/notifications/notificationText"
import type { AssetUnits } from "@obsidion/wallet-features/flows/token/assetUnits"
import { notificationLanding } from "@obsidion/wallet-features/flows/notifications/notificationLanding"
import { BUG_REPORTS_PATH } from "../../settings/settingsPaths"
import { INVEST_PATH, WALLET_PATH } from "../navPaths"

export interface NotificationRoute {
  to?: string
  state?: Record<string, string | true>
  activate?: boolean
  migration?: "residuals" | "run"
  recheckLinks?: boolean
}

export function notificationRoute(
  entry: NotificationEntry,
  session: Pick<Session, "registrations"> & Partial<Pick<Session, "page">>,
  claims?: ClaimSources,
  units?: AssetUnits,
  assets?: readonly Pick<SpotAsset, "id" | "held">[],
): NotificationRoute | null {
  const t = entry.target as {
    type: string
    run?: string
    txHash?: string
    row?: string
    bridgeKind?: string
    sourceId?: string
    contactId?: string
  }
  if (t.type === "contact.added") {
    return t.contactId ? { to: `/contacts/${encodeURIComponent(t.contactId)}` } : null
  }
  if (t.type === "request.share") {
    const requestId = (entry.target as { requestId?: string }).requestId
    return requestId ? { to: `/request-links/${encodeURIComponent(requestId)}` } : null
  }
  if (t.type === "split.detail") {
    const index = (entry.target as { index?: number }).index
    return index === undefined ? null : { to: `/splits/${index}` }
  }
  if (t.type === "migration.residuals") return { migration: "residuals" }
  if (t.type === "migration.run") return { migration: "run" }
  if (t.type === "withdraw.oldVersion") return { to: "/activity" }
  if (t.type === "backup.add") return { to: "/activity", state: { openPasskeys: true } }
  if (t.type === "previous.move") return { to: "/settings", state: { openAccountHistory: true } }
  if (t.type === "bugReport.list") return { to: BUG_REPORTS_PATH }
  if (t.type === "registration.pending") {
    if (pendingTicketRegistration(session)) return { to: "/", activate: true }
    const tag = (entry.target as { tag?: string }).tag
    return tag ? { to: `/claim/${encodeURIComponent(tag)}` } : null
  }
  const bridge = session.page && acrossBridge(session.page.config)
  const notice = fmt(copy.panel.toast, notificationText(entry, bridge, claims, units))
  const failure =
    t.type === "reorg.txDetail" || (t.bridgeKind === "withdrawal" && /:failed(:|$)/.test(entry.id))
  const noticeStale: Record<string, string> =
    failure && entry.severity === "error" ? { noticeStaleOn: "success" } : {}
  const landing = notificationLanding(entry, assets)
  if (landing === "wallet") return { to: WALLET_PATH }
  if (landing) return { to: `${INVEST_PATH}/${encodeURIComponent(landing.asset)}` }
  if (t.type === "bridgeIn.detail") {
    const id = (entry.target as { id?: string }).id
    return id ? { to: "/activity", state: { openBridgeIn: id, notice } } : null
  }
  if (t.type === "upgrade.run" && t.run) {
    return { to: "/activity", state: { openUpgradeRun: t.run, notice } }
  }
  if (t.type === "bridge.txDetail" && t.sourceId) {
    return {
      to: "/activity",
      state:
        t.bridgeKind === "withdrawal"
          ? { openWithdrawalId: t.sourceId, notice, ...noticeStale }
          : { openDepositAddress: t.sourceId, notice },
    }
  }
  if (!t.txHash) return null
  const row: Record<string, string> = t.row ? { openTxRow: t.row } : {}
  const route = { to: "/activity", state: { openTxHash: t.txHash, ...row, notice, ...noticeStale } }
  return t.type.startsWith("paylink.") ? { ...route, recheckLinks: true } : route
}
