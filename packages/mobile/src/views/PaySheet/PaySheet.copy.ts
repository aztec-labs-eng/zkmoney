/** `{amount}` is dollars and `{tag}` a tag with its @. */
export const copy = {
  tag: {
    title: "Send to @{tag}",
    subtitle: "{tag}.zk.money",
    submit: "Send funds",
    confirm: "Confirm & send",
  },
  link: {
    title: "Send a paylink",
    subtitle: "Anyone with the link can claim it.",
    submit: "Next",
    confirm: "Create paylink",
  },
  amount: "Amount",
  /** Under the amount, `{amount}` in dollars. */
  balance: "Balance: {amount}",
  checking: "Checking balance…",
  max: "Max",
  note: "Message",
  notePlaceholder: "Add a message (optional)",
  overspent: "Balance not enough",
  /** While network fees are above what the ClaimFPC sponsors. */
  feesAboveCap: "Network fees are too high to send right now. Your funds are safe.",
  amountProblem: { number: "Enter a number", places: "Use up to 2 decimal places" },
  rows: {
    type: "Type",
    amount: "Amount",
    fee: "Fee",
    expiry: "Expiry",
    note: "Note",
    from: "From",
    recipient: "Recipient",
  },
  send: "Send",
  free: "Free",
  /** How long a paylink can be claimed: the engine's `CLAIM_WINDOW_SECONDS` (mobile-engine payments.ts). */
  expiry: "30 days",
  /** Who can claim a paylink: anyone when it carries a voucher, as the web wallet's review says. */
  recipient: {
    checking: "Checking…",
    anyone: "No account needed",
    account: "Needs a zk.money account",
  },
  working: {
    stage: "Preparing transaction…",
    hint: "Confirm with your passkey when asked.",
    warn: [
      "Keep the app open until it's sent.",
      "Closing it stops the transaction. Your funds stay where they are.",
    ],
  },
  sent: { title: "On its way", lead: "To {tag}" },
  ready: {
    title: "Paylink ready",
    lead: "Anyone with this link can claim {amount}. Share it now: the app doesn't keep your paylinks.",
    /** What VoiceOver calls the paylink's code. */
    code: "Paylink code",
    share: "Share",
    shareText: "I sent you {amount} on zk.money",
    copy: "Copy paylink",
    copied: "Copied!",
    /** Asked before leaving a paylink that was never shared. */
    leave: {
      title: "Leave without sharing?",
      body: "The app won't show this paylink again.",
      stay: "Stay",
      leave: "Leave",
    },
  },
  done: "Done",
}
