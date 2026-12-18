import type { WrappedCampaign } from "@obsidion/wallet-features/wrapped/wrapped"
import poster from "../../assets/wrapped/2026-poster.png"

/** Whether the 2026 Wrapped pill can show at all. Off until the campaign launches. */
export const WRAPPED_ENABLED = false

/**
 * The 2026 Wrapped campaign. The video lives on the config CDN, outside the build, and the desktop
 * app leaves `videoUrl` empty, so it never shows the pill. The end date and the share page are
 * placeholders until the campaign's owners confirm them.
 */
export const wrapped2026: WrappedCampaign = {
  endsAt: Date.UTC(2027, 0, 15),
  videoUrl:
    import.meta.env.VITE_DESKTOP_BUILD === "true"
      ? ""
      : "https://cdn.zk.money/media/wrapped/2026.mp4",
  posterUrl: poster,
  stillAt: 1.25,
  shareUrl: "https://zk.money/wrapped",
}
