export default {
  sent: "Sent",
  recipientReceived: "Recipient received",
  recipientReceives: "Recipient receives",
  minimumReceived: "Minimum received",
  releasingTo: "Releasing to {chain}",
  // Proposed: one release of several that L1 shows, with nothing to say what it paid.
  released: "Released",
  waiting: {
    finalization: "Waiting for your finalization",
    swap: "Waiting for your swap",
    recovery: "Waiting for your recovery",
  },
  recipientAlias: {
    registration: "Registration address",
    backup: "Backup passkey deposit address",
  },
  titles: {
    registration: "Registration details",
    paylink: "Paylink withdrawal details",
    withdrawal: "Withdrawal details",
  },
  ethOut: " ≈ {amount} ETH",
  checkAgain: "Check again",
  facts: {
    status: "Status",
    to: "To",
    txHash: "Payment ID",
    from: "From",
    paymentLink: "Paylink",
    token: "Token",
    network: "Network",
    l1Tx: "Ethereum ID",
    finalizationTx: "Finalization ID",
    swapTx: "Swap ID",
    recoveredTo: "Recovered to",
    recoveryTx: "Recovery ID",
    exchangeRate: "Exchange rate",
    arrivesAsGas: "Arrives as ETH for network fees",
    fee: "Fee",
    oldVersionFee: "Old version fee",
    newVersionFee: "New version fee",
    youllReceive: "You'll receive",
  },
  // Proposed: folds the address, hashes, token and network away.
  details: "Details",
  // Proposed: a backup passkey fee's sheet.
  backup: {
    hold: "Temporary hold",
    heldNote: "{amount} is returned to your balance when your backup passkey is active.",
    adding: "Your backup passkey is being added.",
    finishYourself:
      "This is taking longer than usual, so you can finish this payment yourself on Ethereum.",
    failed: "This payment did not go through.",
  },
} as const
