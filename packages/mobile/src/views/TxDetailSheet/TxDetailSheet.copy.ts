export const copy = {
  /** A request's cancel, in the words of the web's cancel sheet, which each front draws on its own. */
  cancelRequest: {
    title: "Cancel request?",
    warning: "This will remove the request from your list and can't be undone.",
    keep: "Keep",
    cancel: "Cancel request",
    gone: "This request was already paid or cancelled.",
  },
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
    /** Proposed: the chain a withdrawal landed on, Ethereum included. */
    network: "Network",
    /** Proposed: the coin a withdrawal arrived as, as the pay sheet's Token card names it. */
    token: "Token",
  },
  /** `{tag}` is the counterparty's tag. */
  /** `{name}` is the counterparty's @tag, or the name or short address of the bridged wallet. */
  openContact: "Open {name}",
  share: "Share",
  copyPaylink: "Copy paylink",
  cancelLink: "Cancel link",
  /**
   * A deposit's recovery on the web. A deposit no sweep can move stays at its address,
   * and the web wallet's Recover sends it to an Ethereum wallet. `{amount}` is the deposit's figure.
   */
  /** A move between the wallet and Savings, as Paper's S4 frames word its sheet. */
  move: {
    started: "Started",
    /** While it is on its way: the web's words for its time left, such as "About 12 min left". */
    time: "Time",
    arrived: "Arrived",
    /** What the move paid the network, with its sign: "-$0.84". */
    fee: "Network fee",
    feeAmount: "-{amount}",
    leftSavings: "Left Savings",
    delayed: "This move is taking longer than usual.",
    failed: "Money not moved",
    stranded: "This move didn't finish",
    /** A move into Savings. `{amount}` is what left the wallet. */
    toSavings: {
      lands: "Lands in Savings",
      landed: "Landed in Savings",
      delayed: "It's still on its way, and we'll let you know when it lands in Savings.",
      failed: "This move didn't go through, so your {amount} is still in your Wallet.",
      stranded:
        "Your {amount} left your Wallet but didn't reach Savings. Only you can recover it, to an Ethereum wallet, from zk.money on the web.",
    },
    /** A move back to the wallet. `{amount}` is what left Savings. */
    toWallet: {
      lands: "Lands in Wallet",
      landed: "Landed in Wallet",
      delayed: "It's still on its way, and we'll let you know when it lands in your Wallet.",
      failed: "This move didn't go through, so your {amount} is still in Savings.",
      stranded:
        "Your {amount} left Savings but didn't reach your Wallet. Only you can recover it, to an Ethereum wallet, from zk.money on the web.",
    },
  },
  recovery: {
    lead: "This {amount} couldn't be added to your balance.",
    body: "It's still at its deposit address, and only you can recover it.",
    next: "Recover it to an Ethereum wallet from zk.money on the web.",
    /** Instead of `next`, while this phone lacks the details that recovering the deposit needs. */
    pending: "Recovering it needs details this phone hasn't found yet. Check back later.",
    open: "Recover on web",
    copyAddress: "Copy address",
    copied: "Copied",
  },
}
