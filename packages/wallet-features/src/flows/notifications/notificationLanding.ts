import type { NotificationEntry, SpotAsset } from "@obsidion/front-core/headless"
import { landingAsset } from "../invest/investAsset"

export type NotificationLanding = { asset: string } | "wallet"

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
