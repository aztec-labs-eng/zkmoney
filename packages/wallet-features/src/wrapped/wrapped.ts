/** A year-end Wrapped video: until when the Accounts pill offers it, and what it plays and shares. */
export interface WrappedCampaign {
  /** When the pill stops showing, in ms since the epoch. */
  endsAt: number
  /** The video. Empty, the pill never shows, so the campaign ships before its video is hosted. */
  videoUrl: string
  /** The pill's poster: the video's 2026 frame as one strip, padded for a capsule's round ends. */
  posterUrl: string
  /** Seconds into the video of the frame a player that opens paused shows. */
  stillAt: number
  /** The page a shared post links to. */
  shareUrl: string
}

/**
 * Whether the pill shows: the campaign has a video and has not ended, this device has not
 * dismissed it, and no keep-open notice holds the place it shares with it.
 */
export const selectWrappedShown = (
  campaign: WrappedCampaign,
  { now, dismissed, noticeShown }: { now: number; dismissed: boolean; noticeShown: boolean },
): boolean => campaign.videoUrl !== "" && now < campaign.endsAt && !dismissed && !noticeShown

/** X's post composer, filled with `text` and the campaign's page; the person edits it before posting. */
export const wrappedPostUrl = (campaign: WrappedCampaign, text: string): string =>
  `https://x.com/intent/post?${new URLSearchParams({ text, url: campaign.shareUrl })}`

/** A point in the video as `m:ss`. */
export const playTime = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
}
