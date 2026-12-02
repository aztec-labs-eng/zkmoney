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
}
