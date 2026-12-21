// Proposed copy, pending review: the 2026 Wrapped pill and its player (Paper Pi5).
export default {
  /** The pill's and the player's accessible name; they show `titleShown`. */
  title: "Your 2026, wrapped",
  titleShown: "2026 wrapped",
  watch: "Watch video",
  dismiss: "Dismiss",
  play: "Play",
  pause: "Pause",
  mute: "Mute",
  unmute: "Unmute",
  /** The video's progress, e.g. "0:12 / 0:23". */
  time: "{elapsed} / {total}",
  again: "Watch again",
  /** The share button's name; it shows `shareShown` and the X logo for the X. */
  share: "Share on X",
  shareShown: "Share on",
  close: "Close",
  /** A video that cannot load; its Play glyph, named `retry`, loads it again. */
  failed: "The video didn't load.",
  retry: "Try again",
  /** The post X opens with, before the campaign's link. */
  post: "2026 Wrapped by @zk_money\n\nNothing to show.\n\nPrivate by default.",
  /** The post's last line, with the person's invite link. */
  postInvite: "User {link}",
} as const
