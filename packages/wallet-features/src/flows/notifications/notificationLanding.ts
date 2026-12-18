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
