import exit from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"

/**
 * `{symbol}` is a token's symbol, `{minutes}` whole minutes, `{sent}`, `{credited}` and `{amount}`
 * figures, `{target}` where a recovery sent the funds.
 */
export const copy = {
  title: "Add money",
  back: "Back",
  code: "Deposit address",
  copy: "Copy address",
  copyAgain: "Copy address again",
  copied: "Copied",
  backToWallet: "Back to wallet",
  minutes: "About {minutes} min",
  minutesLeft: "About {minutes} min left",
  arrivesIn: "Arrives in",
  fee: "Fee",
  limits: "Min · Max",
  /** `{min}` and `{max}` are the least and most one deposit moves. */
  limitsValue: "{min} · {max}",
  sent: "Sent",
  youGet: "You’ll get",
  youGot: "You got",
  view: {
    copy: {
      title: "Send {symbol} on Ethereum",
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
  /** The stuck deposit's way back out, in the web wallet's words. */
  exit: {
    connect: exit.connect,
    /** `{address}` is the connected wallet's. */
    recoverTo: exit.recoverTo,
    approve: exit.stage.recover.signing,
    yourWallet: exit.done.yourWallet,
  },
  /** Before the sweep names the figure. */
  addedNoFigure: "Funds added",
  steps: {
    received: "Received on Ethereum",
    moving: "Moving it to zk.money",
    moved: "Moved to zk.money",
    inWallet: "In your wallet",
  },
}
