export default {
  finalize: "Finalize it yourself",
  runSwap: "Run swap manually",
  recover: "Recover",
  viewReceipt: "View receipt",
  /** The Ethereum wallet option's second line. */
  external: {
    failed: "Couldn't check availability.",
    checking: "Checking availability…",
    unreadable: "Couldn't check when this link can be claimed. Tap to try again.",
    connecting: "Connecting…",
    ready: "Slower. This payment will be public on the blockchain.",
  },
  /** The zk.money option's second line. */
  account: {
    retry: "Couldn't check what this link pays for. Tap to try again.",
    checking: "Checking what this link pays for…",
    signup: "Create an account to receive it. Your balance stays private.",
    ready: "Instant. Your balance stays private.",
  },
  youWithdrew: "You withdrew",
  withdrawnTo: "{status}, to {recipient}",
  noVoucher: "Log in or sign up to zk.money to receive your payment",
  choose: "Choose how to receive payment",
  private: "Private",
  receiveToAccount: "Receive to zk.money",
  claimToEthereum: "Claim to an Ethereum wallet",
  tryAgain: "Try again",
  haveAccount: "Already have an account?",
  logIn: "Log in",
} as const
