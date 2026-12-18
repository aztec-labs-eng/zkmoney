import type { WrappedCampaign } from "@obsidion/wallet-features/wrapped/wrapped"
import poster from "../../assets/wrapped/2026-poster.png"

/** A dev server's `?wrappedVideo=<url>` stands in for the hosted video, to preview the pill. */
const devVideo = () =>
  (import.meta.env.DEV && new URLSearchParams(window.location.search).get("wrappedVideo")) || ""

/**
 * The 2026 Wrapped campaign. The pill stays hidden until `videoUrl` names the hosted video. The
 * wallet's pages require CORP, so a video on another origin must send
 * `Cross-Origin-Resource-Policy: cross-origin`. The end date and the share page are placeholders
 * until the campaign's owners confirm them.
 */
export const wrapped2026: WrappedCampaign = {
  endsAt: Date.UTC(2027, 0, 15),
  videoUrl: devVideo(),
  posterUrl: poster,
  stillAt: 1.25,
  shareUrl: "https://zk.money/wrapped",
}
