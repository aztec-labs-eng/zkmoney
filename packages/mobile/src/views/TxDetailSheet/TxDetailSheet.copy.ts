import exit from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"

export const copy = {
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
  },
  /** `{tag}` is the counterparty's tag. */
  /** `{name}` is the counterparty's @tag, or the name or short address of the bridged wallet. */
  openContact: "Open {name}",
  share: "Share",
  copyPaylink: "Copy paylink",
  recover: exit.recover,
  cancelLink: "Cancel link",
  /**
   * A deposit's recovery on the web. A deposit no sweep can move stays at its address,
   * and the web wallet's Recover sends it to an Ethereum wallet. `{amount}` is the deposit's figure.
   */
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
