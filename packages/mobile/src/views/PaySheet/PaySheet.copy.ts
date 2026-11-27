/** `{amount}` is dollars and `{tag}` a tag with its @. */
export const copy = {
  tag: {
    title: "Send to @{tag}",
    subtitle: "{tag}.zk.money",
    submit: "Send",
    submitAmount: "Send {amount}",
  },
  /**
   * Proposed. `{address}` names the wallet: its saved name, else its short address. `{fee}` and
   * `{amount}` are dollars, `{network}` a network's name, and `{received} {coin}` what lands there.
   */
  address: {
    title: "Send to {address}",
    subtitle: "{network} wallet",
    note: "Includes a {fee} network fee.",
    /** Under the amount, when it does not cover the fee. */
    belowFee: "Enter more than the {fee} fee",
    /** Under the amount, when another chain's fees take more than it. */
    minimum: "Enter at least {amount} to send to this network",
    /** Under the button, to another chain once its quote is in. */
    lands:
      "At least {received} {coin} arrives on {network}, after up to {fee} in network and bridge fees.",
    /** Under the button, to another chain before its quote is in. */
    landsLater: "The fees to {network} show once you enter an amount.",
  },
  link: {
    title: "Send a paylink",
    subtitle: "Anyone with the link can claim it, no address needed.",
    submit: "Create paylink",
    /** Under the button. */
    note: "The money leaves your balance now. You can cancel it any time before it's claimed.",
  },
  amount: "Amount",
  /**
   * Under the amount, `{amount}` in dollars: what can be spent, the balance less a payment still
   * waiting for its block.
   */
  available: "Available: {amount}",
  /** The figure while the wallet page's eye hides it. */
  hidden: "$••••••",
  /** What VoiceOver says for it. */
  hiddenSpoken: "Hidden",
  checking: "Checking balance…",
  max: "Max",
  note: "Message",
  notePlaceholder: "Add a message (optional)",
  overspent: "Not enough available",
  amountProblem: { number: "Enter a number", places: "Use up to 2 decimal places" },
  /** From the tap until the passkey answers. */
  wait: {
    beat: {
      /** While the page holds the payment until the last one is in a block. */
      landing: "Waiting for your last payment to land…",
      preparing: "Preparing transaction…",
      passkey: "Confirm with your passkey",
      proving: "Proving privately…",
      sending: "Sending to the network…",
    },
    /** After 20 s of Preparing, `{time}` as `0:23`, as it shows and as VoiceOver reads it. */
    slow: "Taking longer than usual · {time}",
    slowSpoken: "Taking longer than usual, {time}",
    slowWhy: "The first payment after you sign in takes the longest.",
    /** What VoiceOver calls the button that closes the sheet while it waits for the last payment. */
    close: "Close",
    /** The last payment failed while this one waited for it: it goes only if sent anyway. */
    held: {
      title: "Your last payment didn't go through",
      send: "Send anyway",
      cancel: "Cancel",
    },
  },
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
    /** Under the buttons in place of `note` until the paylink is in a block, as the web wallet says. */
    pending: "The link can be claimed once the network confirms it.",
  },
  /** The demo's words: its payments run on sample funds, and nothing is sent. */
  demo: {
    /** Over the title. */
    pill: "Demo",
    /** Under the button, in place of the paylink's note. */
    note: "This is a demo. Nothing is sent, and no money moves.",
    /** The passkey step, which the demo simulates. */
    passkey: {
      title: "Simulated passkey approval",
      line: "In the real app, your passkey approves this.",
    },
    ready: {
      note: "This is a demo paylink. It opens nothing, and nobody can claim it.",
      shareText: "A zk.money demo paylink for {amount}. It opens nothing.",
    },
  },
}
