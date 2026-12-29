import { copy as paymentCopy } from "../../logic/payment/payment.copy.ts"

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
    /** Over the button for a fast DAI withdrawal, where `{fee}` includes the `{tip}` fast tip. */
    noteWithTip: "Includes {fee} in fees (with {tip} tip).",
    /** Under the amount, when it does not cover the fee. */
    belowFee: "Enter more than the {fee} fee",
    /** Under the amount, when another chain's fees take more than it. */
    minimum: "Enter at least {amount} to send to this network",
    /** Over the button, to another chain once its quote is in. */
    lands:
      "At least {received} {coin} arrives on {network}, after up to {fee} in network and bridge fees.",
    /** Over the button, for another chain or a swapped coin, until an amount is typed. */
    landsLater: "The fees to {network} show once you enter an amount.",
    /** Under the coin picker, for an ether.fi Cash address, which is offered USDC and USDT alone. */
    etherfi: "Only USDC or USDT reach an ether.fi Cash balance.",
    /** For an ether.fi Cash address where the deployment pays DAI alone, so Send stays off. */
    etherfiNone:
      "Only USDC or USDT reach an ether.fi Cash balance, and neither can be sent here yet.",
    /** For an ether.fi Cash address on a network ether.fi does not credit, so Send stays off. */
    etherfiUnsupported: "ether.fi Cash doesn't accept deposits on {network}.",
    /** Over the button, `{amount}` in `{coin}` rounded down, for USDC or USDT. */
    arrives: "About {amount} {coin} arrives after the {fee} network fee.",
    /** Over the button for a fast USDC or USDT withdrawal, where `{fee}` includes the `{tip}` fast tip. */
    arrivesWithTip: "About {amount} {coin} arrives after {fee} in fees (with {tip} tip).",
    /** Over the button once the person adds ETH for gas, `{gas}` in dollars. */
    arrivesWithGas: "About {amount} {coin} and {gas} of ETH arrive, after {fee} in fees.",
    /** Over the button while the page prices `{coin}`. */
    pricing: "Checking the {coin} price…",
    /** Under the amount or over the button when the fee leaves nothing to swap. */
    swapBelowFee: "Enter more to cover the network fee",
    /** Under the amount or over the button when the fee and fast tip leave nothing to swap. */
    swapBelowFeeWithTip: "Enter more to cover the fees",
    /** The button, when the question of ETH for gas comes next. */
    continue: "Continue",
    /** Under "Sending {amount}" at the passkey, when the total carries ETH for gas. */
    parts: "{amount}, plus {gas} of ETH for gas",
    /** On the question of ETH for gas, once the balance fell below the amount. */
    overBalance: "You have {balance}. Go back and enter a lower amount.",
    /** The same, while the wallet page's eye hides the balance. */
    overBalanceHidden:
      "This amount is more than you have available. Go back and enter a lower amount.",
    /** On that question, when the fees leave nothing to arrive whatever the ETH. */
    belowFees: "This amount doesn't cover the fees. Go back and enter more.",
    /** On that question, when they leave nothing with the ETH picked, and None may. */
    gasBelowFee:
      "This amount doesn't cover the fees with ETH. Choose None, or go back and enter more.",
    /** When the page can't price the ETH for gas of a DAI withdrawal. */
    gasUnpriced: "Couldn't get the ETH price. Try again, or choose None to send without ETH.",
    /** When the ETH picked for gas won't be added after all. */
    gasDropped: {
      /** The address can't take it any more, as after a failed read. */
      unavailable: "Can't add ETH right now",
      /** The address got ETH since. */
      held: "This address already has ETH",
      body: "This withdrawal will arrive without ETH for gas.",
    },
  },
  /** Proposed. Under the amount while the account's @tag registers, and the button stays off. */
  registering: "Your @{tag} is still registering. You can send once it's registered.",
  registeringNoTag: "Your account is still registering. You can send once it's registered.",
  link: {
    title: "Send a paylink",
    subtitle: "Anyone with the link can claim it, no address needed.",
    submit: "Create paylink",
    /** Under the button. */
    note: "The money leaves your balance now. You can cancel it any time before it's claimed.",
  },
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
  /** Under an amount over what can be spent, `{balance}` in dollars. */
  overspent: "You have {balance}. Enter a lower amount.",
  /** The same, while the wallet page's eye hides the balance. */
  overspentHidden: "That's more than you have available. Enter a lower amount.",
  /** From the tap until the passkey answers, or until a request to a contact has gone. */
  wait: {
    beat: { ...paymentCopy.beat, requesting: "Requesting…" },
    /** After 20 s of Preparing, `{time}` as `0:23`, as it shows and as VoiceOver reads it. */
    slow: "Taking longer than usual · {time}",
    slowSpoken: "Taking longer than usual, {time}",
    slowWhy: "The first payment after you sign in takes the longest.",
    /**
     * The last payment failed while this one waited for it: it goes only if sent anyway. The pay
     * sheet's tile shows `title`, `body` and `view`; the move sheet `title`, `send` and `cancel`.
     */
    held: {
      title: "Your last payment didn't go through",
      body: "This one waited and wasn't sent. Send it now, or open the last one first.",
      view: "View last payment",
      send: "Send anyway",
      cancel: "Cancel",
    },
  },
  ready: {
    title: "Paylink created",
    lead: "Anyone with this link can claim {amount}. Only share it with the person you're paying.",
    /** What VoiceOver calls the paylink's code. */
    code: "Paylink code",
    share: "Share",
    shareText: "I sent you {amount} on zk.money",
    copy: "Copy paylink",
    copied: "Copied",
    /** Under the buttons. */
    note: "If it isn't claimed, cancel it from Activity to get your money back.",
    /** Under the buttons in place of `note` until the paylink is in a block. */
    pending: "You can share it now. It can be claimed once the network confirms it.",
    /**
     * While nobody can say yet whether the paylink went, because the wallet page went away before
     * it replied: `title` in place of the sheet's, and `line` in place of the line under the
     * buttons.
     */
    unknown: {
      title: "Paylink pending",
      line: "Wait for it to finish before you create another paylink.",
    },
  },
  /** The demo's words: its payments run on sample funds, and nothing is sent. */
  demo: {
    /** Over the title. */
    pill: "Demo",
    /** Over or under the button, in place of the sheet's own line. */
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
