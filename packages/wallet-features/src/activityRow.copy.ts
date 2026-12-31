export default {
  ethereum: "Ethereum",
  counterparty: {
    upgrade: "Upgrade",
    deposit: "Deposit",
    requestLink: "Request link",
    faucetDrip: "Faucet drip",
    faucet: "Faucet",
    unknown: "Unknown",
    unknownSender: "Unknown sender",
    tag: "@{tag}",
    backupPasskeyAdded: "Backup passkey added",
    // Proposed: a backup passkey funding's title until its add runs.
    backupPasskeyFunding: "Backup passkey funding",
    // Proposed: a backup passkey add's fee row until its add runs.
    backupPasskeyFee: "Backup passkey fee",
    bridgeIn: "Deposit",
  },
  badge: {
    leftOldVersion: "Left old version",
    registration: "Registration",
    paylinkToEthereum: "Paylink → Ethereum",
    arrived: "Arrived",
    requested: "Requested",
    freshAddress: "Fresh address",
    oneTransfer: "1 payment",
    transfers: "{count} payments",
    arrivedOf: "{arrived} of {total} arrived",
    oldVersion: "Old version",
  },
  status: {
    pending: "Pending",
    // Proposed copy, pending review: a deposit on its way in.
    arriving: "Arriving",
    failed: "Failed",
    paid: "Paid",
    youOwe: "You owe",
    owesYou: "Owes you",
    unpaid: "Unpaid",
    paymentDetected: "Payment detected",
    releasing: "Releasing",
    // Proposed: a backup passkey add's fee row until its add runs.
    inProgress: "In progress",
  },
  /** A cross-chain payment's word, by where it stands. */
  bridgeIn: {
    signing: "Pending",
    pending: "Pending",
    filled: "Receiving",
    refunded: "Refunded",
    expired: "Expired",
    failed: "Failed",
  },
  stuck: "Taking longer than usual",
  // Proposed: a backup passkey fee row's line, in place of its time: the hold sent on top.
  hold: {
    held: "{amount} held",
    returned: "{amount} returned",
  },
  amount: {
    any: "Any amount",
    detecting: "Detecting amount…",
    unknown: "--",
  },
  action: {
    checkAgain: "Check again",
    sweep: "Add to balance",
    // Proposed: a feed row's own sweep button.
    sweepRow: "Add",
    recover: "Recover",
    finalize: "Finalize manually",
    runMove: "Run move manually",
    processManually: "Process manually",
    reclaim: "Reclaim money",
    cancelLink: "Cancel link",
    share: "Share",
    copied: "Copied",
    copyLink: "Copy link",
    decline: "Decline",
    pay: "Pay",
    cancelRequest: "Cancel request",
  },
  shareText: "I sent you {amount} on zk.money",
  aria: {
    withdrawal: "Open withdrawal details",
    // Proposed.
    backupPasskey: "Open backup passkey details",
    // Proposed: the row opens the add's progress while it runs.
    backupProgress: "Open backup passkey progress",
    upgrade: "Open upgrade details",
    deposit: "Open deposit details",
    request: "Open request details",
    requestLink: "Open request link details",
    // Proposed.
    split: "Open split details",
    transaction: "Open payment details",
    oldVersionWithdrawal: "Open the withdrawal on Ethereum",
    bridgeIn: "Open deposit details",
    registration: "Open registration deposit details",
  },
} as const
