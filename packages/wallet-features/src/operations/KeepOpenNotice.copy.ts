export default {
  /** What runs, e.g. "Sending $24.00 to @ada". */
  doing: "{live} {summary}",
  /** Beside what runs. */
  keep: "Keep this {place} open until it's {until}",
  /** A page the phone suspends stops proving, as a closed one does. */
  keepPhone: "Keep this {place} open and on screen until it's {until}",
  /** What the keep line waits for, by flow; `untilSent` for any flow not listed. */
  until: {
    "paylink-create": "created",
    "request-link": "created",
    "split": "created",
    "split-update": "updated",
    "split-cancel": "cancelled",
    "pay-details": "saved",
  } as Readonly<Record<string, string>>,
  untilSent: "sent",
  /** A flow whose notice names its own subject, and once done says it in one sentence. */
  own: {
    "pay-details": {
      doing: "Saving your payment method",
      done: "Your payment method is saved",
    },
  } as Readonly<Record<string, { doing: string; done: string }>>,
  /** Once it is sent, beside its word, e.g. "Sent · $24.00 to @ada". */
  safe: "{summary}",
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
    "pay-details": "Saved",
    "migration": "Upgraded",
    "deposit-refund": "Refunded",
  } as Readonly<Record<string, string>>,
  /** Once it failed, beside the flow's failed title: whether money moved, or what to do next. */
  failed: {
    "send": "The amount is still in your balance",
    "withdraw": "The amount is still in your balance",
    "old-version-withdraw": "The amount is still in the old version",
    "deposit-refund": "The amount is still in your v5 deposit",
    "savings": "The amount is still where it was",
    "backup-move": "The amount is still in your previous account",
    "paylink-create": "The amount is still in your balance",
    "paylink-claim": "The money is still in the paylink",
    "paylink-claim-l1": "The money is still in the paylink",
    "paylink-reclaim": "The money is still in the paylink",
    // Proposed.
    "request": "Try again from the request",
    // Proposed.
    "request-decline": "The request is still open",
    // Proposed.
    "request-report": "Try again to tell them",
    "request-link": "Try again to create a new link",
    "split": "Try again to create a new link",
    "split-update": "The link still shows the earlier details",
    "split-cancel": "The link is still open",
    "pay-details": "Nothing changed",
    "migration": "Anything not moved is still in the old version",
    "migration-arrival": "Nothing moved",
  } as Readonly<Record<string, string>>,
  /** The browser tab's title, read off the tab strip. */
  tabTitle: {
    keep: "⏳ {live}… keep me open",
    safe: "✓ Sent · zk.money",
  },
} as const
