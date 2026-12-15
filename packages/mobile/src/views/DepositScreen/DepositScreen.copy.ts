import exit from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"

/**
 * `{symbol}` is a token's symbol, `{network}` the network it's sent on, `{minutes}` whole minutes,
 * `{sent}`, `{credited}` and `{amount}` figures, `{target}` where a recovery sent the funds, `{tab}`
 * the name of a tab in the tab bar.
 */
export const copy = {
  title: "Add money",
  back: "Back",
  ethereum: "Ethereum",
  code: "Deposit address",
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
    recovering: { title: exit.title.recover, lead: exit.stage.confirming },
    recovered: { title: exit.title.recovered, lead: exit.done.recovered },
  },
  /** Where a recovery sent the funds. */
  yourWallet: exit.done.yourWallet,
  /** Before the sweep names the figure. */
  addedNoFigure: "Money added",
  steps: {
    received: "Received on {network}",
    moving: "Moving it to zk.money",
    moved: "Moved to zk.money",
    inWallet: "In your wallet",
  },
}
