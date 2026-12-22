import type { WrappedCampaign } from "@obsidion/wallet-features/wrapped/wrapped"
import poster from "../../assets/wrapped/2026-poster.png"

export const WRAPPED_ENABLED = true

export const wrapped2026: WrappedCampaign = {
  endsAt: Date.UTC(2027, 0, 15),
  videoUrl:
    import.meta.env.VITE_DESKTOP_BUILD === "true"
      ? ""
      : "https://cdn.zk.money/media/wrapped/2026.mp4",
  posterUrl: poster,
  stillAt: 1.25,
  shareUrl: "https://x.com/zk_money/status/2135043045624037400",
}
