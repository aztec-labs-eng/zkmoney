/** The two ways a passkey sheet hands over what happened: as text to paste, or as a report. */
export default {
  copy: "Copy details",
  copied: "Details copied",
  send: "Send report",
  sending: "Sending…",
  sent: "Report sent",
  failed: "The report didn't send. Try again, or copy the details.",
  /** Before the reference, so support can find the report it names. */
  reference: "Reference",
} as const
