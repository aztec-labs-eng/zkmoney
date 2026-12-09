export default {
  /** What runs, e.g. "Sending $24.00 to @ada". */
  doing: "{live} {summary}",
  /** Beside what runs. */
  keep: "Keep this {place} open until it's {until}.",
  /** A page the phone suspends stops proving, as a closed one does. */
  keepPhone: "Keep this {place} open and on screen until it's {until}.",
  /** What the keep line waits for, by flow; `untilSent` for any flow not listed. */
  until: {
    "paylink-create": "created",
    "request-link": "created",
    "split": "created",
    "split-update": "updated",
    "split-cancel": "cancelled",
  } as Readonly<Record<string, string>>,
  untilSent: "sent",
  /** Once it is sent, beside its word, e.g. "Sent · $24.00 to @ada." */
  safe: "{summary}.",
  /** The word for sent, by flow; `sent` for any flow not listed. */
  sent: "Sent",
  done: {
    "paylink-create": "Created",
    "paylink-claim": "Claimed",
    "paylink-reclaim": "Recovered",
    "request-link": "Created",
    "split": "Created",
    "split-update": "Updated",
    "split-cancel": "Cancelled",
  } as Readonly<Record<string, string>>,
  /** The browser tab's title, read off the tab strip. */
  tabTitle: {
    keep: "⏳ {live}… keep me open",
    safe: "✓ Sent · zk.money",
  },
} as const
