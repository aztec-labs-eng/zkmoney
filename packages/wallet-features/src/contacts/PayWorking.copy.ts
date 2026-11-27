export default {
  /** The warning every working beat shows, as its two lines. Nothing is sent while it shows. */
  warning: [
    "Keep this tab open until it's sent.",
    "Closing it stops the transaction. Your funds stay where they are.",
  ],
  beats: {
    preparing: "Preparing transaction…",
    signing: "Confirm with passkey…",
    proving: "Proving privately…",
  },
  cancel: "Cancel",
} as const
