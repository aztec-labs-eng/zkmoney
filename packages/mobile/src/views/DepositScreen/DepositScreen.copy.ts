import addressCopy from "@obsidion/wallet-features/deposit/DepositAddressSheet/DepositAddressSheet.copy"
import depositCopy from "@obsidion/wallet-features/deposit/DepositScreen/DepositScreen.copy"
import { fill } from "../../logic/fill/fill"

/**
 * `{symbol}` is a token's symbol, `{network}` the network it's sent on, `{minutes}` whole minutes,
 * `{sent}` and `{credited}` figures, `{tab}` the name of a tab in the tab bar.
 */
export const copy = {
  title: "Add money",
  back: "Back",
  ethereum: "Ethereum",
  code: "Deposit address",
  /** Under the spinner while the address is announced, which a new one waits for. */
  creating: addressCopy.title.creating,
  /** The tile with Try again, when no answer came. */
  notLoaded: "Deposit address didn't load. Check your connection, then try again.",
  /** The same tile when the network answered. Proposed copy, pending review. */
  notCreated: "Deposit address didn't load. Try again in a moment.",
  /** The tile while the account's @tag still registers: it has no other address yet. */
  registering: fill(depositCopy.claiming.note, { tag: depositCopy.tagFallback }).replace(/\.$/, ""),
  copy: "Copy address",
  copyAgain: "Copy address again",
  copied: "Copied",
  backTo: "Back to {tab}",
  minutes: "About {minutes} min",
  minutesLeft: "About {minutes} min left",
  arrivesIn: "Arrives in",
  fee: "Deposit fee",
  limits: "Min · Max",
  /** `{min}` and `{max}` are the least and most one deposit moves. */
  limitsValue: "{min} · {max}",
  sent: "Sent",
  youGet: "You’ll get",
  youGot: "You got",
  view: {
    copy: {
      title: "Send {symbol} on {network}",
      lead: "Use any wallet or exchange. We’ll let you know when it arrives.",
    },
    waiting: {
      title: "Waiting for your {symbol}",
      lead: "You can leave this page. We’ll let you know when it arrives.",
    },
    arriving: {
      title: "Your {symbol} is on its way",
      lead: "It’ll be in your wallet in about {minutes} min.",
    },
    added: { title: "{credited} added", lead: "It’s in your wallet and ready to use." },
    stuck: {
      title: "Your {symbol} didn’t arrive",
      lead: "Something stopped it on its way to your wallet.",
    },
  },
  /** Before the sweep names the figure. */
  addedNoFigure: "Money added",
  steps: {
    received: "Received on {network}",
    moving: "Moving it to zk.money",
    moved: "Moved to zk.money",
    inWallet: "In your wallet",
  },
}
