import type { NotificationEntry, SpotAsset } from "@obsidion/front-core/headless"
import { landingAsset } from "../invest/investAsset"

/** Where an arrived deposit's notification opens: the investing asset it landed in, or Wallet. */
export type NotificationLanding = { asset: string } | "wallet"

/**
 * Where a notification opens because its money landed there. Undefined for an entry that names no
 * landing, such as a deposit still on its way or held up, and while the assets are unread.
 */
export function notificationLanding(
  entry: Pick<NotificationEntry, "target">,
  assets: readonly Pick<SpotAsset, "id" | "held">[] | undefined,
): NotificationLanding | undefined {
  const { target } = entry
  const landing =
    target.type === "bridge.txDetail" && target.bridgeKind === "deposit"
      ? target.landing
      : undefined
  if (!landing || !assets) return undefined
  const asset = landingAsset(landing.settlesIn, assets)
  return asset === undefined ? "wallet" : { asset }
}

/**
 * Whether an entry reports money that moved, and so ends in a check once it finished. A notice,
 * such as a fixed bug report, a registration or a request owed, takes none.
 */
const MOVES_MONEY: Record<NotificationEntry["about"]["kind"], boolean> = {
  bridgeLive: true,
  bridgeEnded: true,
  upgradeRun: true,
  receive: true,
  paylinkClaimed: true,
  operation: true,
  oldVersionWithdrawal: true,
  bridgeInEnded: true,
  paymentBridgeEnded: true,
  previousMove: true,
  registrationLive: false,
  registrationEnded: false,
  backupAdd: false,
  bugReportFixed: false,
  incomingRequest: false,
  claimedPaid: false,
  event: false,
}

/**
 * Whether an entry's row ends in a check: money that finished moving and opens no landing, which
 * would end it in a chevron, as Sent and Received rows do.
 */
export function notificationDone(
  entry: Pick<NotificationEntry, "severity" | "pending" | "about">,
  landing: NotificationLanding | undefined,
): boolean {
  return (
    entry.severity === "success" &&
    !entry.pending &&
    landing === undefined &&
    MOVES_MONEY[entry.about.kind]
  )
}
