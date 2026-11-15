/** Draft wording, not yet approved. `{amount}` is dollars and `{tag}` a tag with its @. */
export const copy = {
  send: {
    title: "Send",
    lead: "From your balance of {amount}.",
    leadUnread: "Reading your balance…",
    submitTag: "Send {amount}",
    submitLink: "Create {amount} paylink",
  },
  request: {
    title: "Request",
    lead: "A link that asks someone to pay you.",
    submit: "Create request link",
  },
  amount: "Amount",
  over: "That's more than your balance.",
  invalidAmount: "Enter an amount in dollars and cents.",
  /** Under a request's empty amount. */
  anyAmount: "Leave blank to let them choose.",
  to: "To",
  toTag: "A @tag",
  toLink: "A paylink",
  tag: "Tag",
  tagPlaceholder: "@tag",
  checking: "Checking…",
  payable: "{tag} can be paid.",
  unknown: "No account uses {tag}.",
  invalidTag: "That isn't a tag.",
  note: "Note (optional)",
  linkHint: "Anyone with the paylink can claim the funds to their zk.money account.",
  cancel: "Cancel",
  working: "Preparing your payment. Confirm with your passkey when asked, and keep the app open until it's sent.",
  sent: { title: "On its way", lead: "{amount} is on its way to {tag}." },
  link: {
    title: "Paylink ready",
    lead: "Whoever opens this paylink can claim {amount} to a zk.money account.",
    keep: "Share it now. The app doesn't keep your paylinks.",
    /** Asked before leaving a paylink that was never shared. */
    leave: {
      title: "Leave without sharing?",
      body: "The app won't show this paylink again.",
      stay: "Stay",
      leave: "Leave",
    },
  },
  asked: {
    title: "Request link ready",
    lead: "Whoever opens this link can pay you {amount}.",
    leadAny: "Whoever opens this link can pay you.",
  },
  share: "Share link",
  done: "Done",
}

/** `text` with each `{key}` replaced by its value. */
export const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "")
