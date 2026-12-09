/** The words a backup passkey's funding withdrawal shows in its Activity sheet and its row. */
export default {
  // Proposed: the sheet's, once the leftover is back.
  returned: "Returned to your balance",
  /** The funding's Activity sheet, which sends the user to the card. */
  recovery: {
    // Proposed: the sheet's lines for each state.
    line: {
      held: "This backup was not added. Its funding is safe at the deposit address until you recover it.",
      sent: "Recovery sent. It lands in a few minutes.",
      recovered: "This backup was not added. Your money was sent back to Ethereum.",
      unread: "Whether this backup was added is not known yet. Passkeys shows where it stands.",
    },
    // Proposed: titles a stopped add's row and sheet.
    notAdded: "Backup passkey not added",
    // Proposed.
    sentBack: "Sent back",
    recoveryTx: "Recovery payment",
    // Proposed.
    openPasskeys: "Open Passkeys",
  },
} as const
