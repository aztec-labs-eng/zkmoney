export default {
  /** What runs, e.g. "Sending $24.00 to @ada". */
  doing: "{live} {summary}",
  /** Beside what runs. */
  keep: "Keep this {place} open until it's sent.",
  /** A page the phone suspends stops proving, as a closed one does. */
  keepPhone: "Keep this {place} open and on screen until it's sent.",
  /** Once it is sent, beside its summary, e.g. "$24.00 to @ada. You can close this tab." */
  safe: "{summary}. You can close this {place}.",
  /** The word for sent, by flow; `sent` for any flow not listed. */
  sent: "Sent",
  done: {
    "paylink-create": "Created",
    "paylink-claim": "Claimed",
    "paylink-reclaim": "Recovered",
    "request-link": "Published",
  } as Readonly<Record<string, string>>,
  /** The browser tab's title, read off the tab strip. */
  tabTitle: {
    keep: "⏳ {live}… keep me open",
    safe: "✓ Sent · zk.money",
  },
} as const
