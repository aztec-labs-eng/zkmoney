import copy from "./wrapped.copy"

export interface WrappedCampaign {
  endsAt: number
  videoUrl: string
  posterUrl: string
  stillAt: number
  shareUrl: string
}

export const selectWrappedShown = (
  campaign: WrappedCampaign,
  { now, dismissed, noticeShown }: { now: number; dismissed: boolean; noticeShown: boolean },
): boolean => campaign.videoUrl !== "" && now < campaign.endsAt && !dismissed && !noticeShown

export const wrappedPostUrl = (campaign: WrappedCampaign, invite: string | undefined): string => {
  const text = invite ? `${copy.post}\n\n${invite}` : copy.post
  return `https://x.com/intent/post?${new URLSearchParams({ text, url: campaign.shareUrl })}`
}

export const WATCHED_DEPTHS = ["25", "50", "75", "100"] as const
export type WatchedDepth = (typeof WATCHED_DEPTHS)[number]

export const depthsReached = (played: number, sent: ReadonlySet<WatchedDepth>): WatchedDepth[] =>
  WATCHED_DEPTHS.filter((depth) => !sent.has(depth) && played * 100 >= Number(depth))

export const playTime = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
}
