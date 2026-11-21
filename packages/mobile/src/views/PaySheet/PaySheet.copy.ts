/** `{amount}` is dollars and `{tag}` a tag with its @. */
export const copy = {
  tag: {
    title: "Send to @{tag}",
    subtitle: "{tag}.zk.money",
    submit: "Send",
    submitAmount: "Send {amount}",
  },
  link: {
    title: "Send a paylink",
    subtitle: "Anyone with the link can claim it, no address needed.",
    submit: "Create paylink",
    /** Under the button. */
    note: "The money leaves your balance now. You can cancel it any time before it's claimed.",
    /** Who can claim it, without a voucher then with one, as the web wallet's review says. */
    recipient: [
      "They'll need a zk.money account to claim it.",
      "They won't need a zk.money account to claim it.",
    ],
  },
  amount: "Amount",
  /** Under the amount, `{amount}` in dollars. */
  balance: "Balance: {amount}",
  /** The balance while the wallet page's eye hides it. */
  hidden: "$••••••",
  /** What VoiceOver says for it. */
  hiddenSpoken: "Hidden",
  checking: "Checking balance…",
  max: "Max",
  note: "Message",
  notePlaceholder: "Add a message (optional)",
  overspent: "Balance not enough",
  /** While network fees are above what the ClaimFPC sponsors. */
  feesAboveCap: "Network fees are too high to send right now. Your funds are safe.",
  amountProblem: { number: "Enter a number", places: "Use up to 2 decimal places" },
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
    lead: "Anyone with this link can claim {amount}. Only share it with the person you're paying.",
    /** What VoiceOver calls the paylink's code. */
    code: "Paylink code",
    share: "Share",
    shareText: "I sent you {amount} on zk.money",
    copy: "Copy paylink",
    copied: "Copied!",
    /** Under the buttons. */
    note: "If it isn't claimed, cancel it from Activity to get your money back.",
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
