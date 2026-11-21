export const copy = {
  /** A value the transaction does not have yet. */
  noValue: "--",
  row: {
    note: "Note",
    dateCreated: "Date created",
    date: "Date",
    txHash: "Tx hash",
    amount: "Amount",
    status: "Status",
    linkExpiry: "Link expiry",
  },
  /** `{tag}` is the counterparty's tag. */
  openContact: "Open @{tag}",
  share: "Share",
  copyPaylink: "Copy paylink",
  /** While a paylink's take-back is proved and sent. */
  working: {
    stage: "Preparing transaction…",
    hint: "Confirm with your passkey when asked.",
    warn: [
      "Keep the app open until it's sent.",
      "Closing it stops the transaction. Your funds stay in the link.",
    ],
  },
}
