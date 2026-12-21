import { fmt } from "../fmt"
import copy from "./wrapped.copy"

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
  /** The page or X post a shared post links to. */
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

/**
 * X's post composer, filled with the post, the person's invite link when they have one, and the
 * campaign's page. A post URL there makes X show the post as a quote. The person edits it before
 * posting.
 */
export const wrappedPostUrl = (campaign: WrappedCampaign, invite: string | undefined): string => {
  const text = invite ? `${copy.post}\n\n${fmt(copy.postInvite, { link: invite })}` : copy.post
  return `https://x.com/intent/post?${new URLSearchParams({ text, url: campaign.shareUrl })}`
}

/** The points in the video `wrapped_watched` reports, in percent of its length. */
export const WATCHED_DEPTHS = ["25", "50", "75", "100"] as const
export type WatchedDepth = (typeof WATCHED_DEPTHS)[number]

/**
 * The depths that playback has passed at `played`, the part of the video played from 0 to 1, and
 * that `sent` does not hold, in order. The end passes all of them.
 */
export const depthsReached = (played: number, sent: ReadonlySet<WatchedDepth>): WatchedDepth[] =>
  WATCHED_DEPTHS.filter((depth) => !sent.has(depth) && played * 100 >= Number(depth))

/** A point in the video as `m:ss`. */
export const playTime = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`
}
