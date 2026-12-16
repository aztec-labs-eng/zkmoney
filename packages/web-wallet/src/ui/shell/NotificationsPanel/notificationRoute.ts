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
import { landingAsset } from "@obsidion/wallet-features/flows/invest/investAsset"
import { BUG_REPORTS_PATH } from "../../settings/settingsPaths"
import { INVEST_PATH } from "../navPaths"

export interface NotificationRoute {
  /** Where the tap lands; unset when it opens something over the current screen. */
  to?: string
  /** Router state the activity feed opens a detail modal from. */
  state?: Record<string, string | true>
  /** Open the pending name's claim review on Home. */
  activate?: boolean
  /** Open the migration dialog, at the residuals' list for their row. */
  migration?: "residuals" | "run"
  /** A sent link's detail: ask the chain whether it was claimed since the last sweep. */
  recheckLinks?: boolean
}

/** The investing asset a deposit entry opens, where it lands in one; undefined otherwise. */
export function landingOf(
  entry: Pick<NotificationEntry, "target">,
  assets: readonly Pick<SpotAsset, "id" | "held">[] | undefined,
): string | undefined {
  const { landing } = entry.target as { landing?: { settlesIn?: string } }
  return landing && assets ? landingAsset(landing.settlesIn, assets) : undefined
}

/**
 * Where a row tap lands: a mutual add opens the contact, funds on an old version the migration
 * dialog, a request link's publish its sheet, a deposit on its way to or arrived in an investing
 * asset that asset's page, everything else the matching activity detail.
 */
export function notificationRoute(
  entry: NotificationEntry,
  session: Pick<Session, "registrations"> & Partial<Pick<Session, "page">>,
  claims?: ClaimSources,
  units?: AssetUnits,
  /** The investing assets, which a deposit may land in; unset until read. */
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
    // A payment link's registration is Home's: its claim runs there and its review reports it, so
    // the wizard's deposit ask is never the place to land.
    if (pendingTicketRegistration(session)) return { to: "/", activate: true }
    const tag = (entry.target as { tag?: string }).tag
    return tag ? { to: `/claim/${encodeURIComponent(tag)}` } : null
  }
  const bridge = session.page && acrossBridge(session.page.config)
  const notice = fmt(copy.panel.toast, notificationText(entry, bridge, claims, units))
  // A failure alert is stale once a re-inclusion confirms its row or revives its withdrawal. A
  // withdrawal's failed entry is one; "Money not sent", an error on the same target, is not.
  const failure =
    t.type === "reorg.txDetail" || (t.bridgeKind === "withdrawal" && /:failed(:|$)/.test(entry.id))
  const noticeStale: Record<string, string> =
    failure && entry.severity === "error" ? { noticeStaleOn: "success" } : {}
  const asset = landingOf(entry, assets)
  if (asset) return { to: `${INVEST_PATH}/${encodeURIComponent(asset)}` }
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
