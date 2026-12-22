const COUNT = ["", "once", "twice", "three times", "four times", "five times", "six times"]
const times = (n: number) => COUNT[n] ?? `${n} times`
const restartWarning = "If you stop now, you'll need to restart the upgrade later."

export const chooseCopy = {
  title: "Upgrade to keep using zk.money",
  waitingTitle: "Upgrade opens once v6 is live",
  stamp: "About 5 min",
  waitingStamp: "Waiting for network",
  waitingNote: "Your balance is safe and will be waiting on v6.",
  balance: "Your balance",
  note: "Unclaimed paylinks have been refunded to your balance.",
  seeTransactions: "See all activity",
  pills: ["Faster deposits", "Faster withdrawals", "Higher limits"],
  upgrade: "Upgrade now",
  withdraw: "Withdraw instead",
  reading: "Reading your balance",
  preparing: "Preparing your upgrade",
  slow: "This can take a few minutes.",
}

export const moveFundsCopy = {
  title: "Move your money",
  body: "Use your passkey to move your money to your upgraded wallet. This takes about 5 minutes.",
  moving: "Moving",
  next: "What happens next?",
  nextEyebrow: "WHAT HAPPENS NEXT",
  steps: (approvals?: number): (readonly [string, string])[] => [
    ...(approvals === undefined
      ? [["Check remaining steps", "Use your passkey if another approval is needed."] as const]
      : approvals > 0
      ? [
          [
            `Confirm with passkey ${times(approvals)}`,
            approvals > 1 ? "Once per step" : "Once, for the whole upgrade",
          ] as const,
        ]
      : []),
    ["Keep zk.money open", restartWarning],
    ["Wait for the upgrade", "You can use your wallet when the upgrade is complete."],
  ],
  button: "Confirm with passkey",
  start: "Upgrade now",
  update: {
    title: "Update your account",
    body: "Use your passkey to update your account on the new zk.money.",
  },
}

export const workingCopy = {
  preparing: "Preparing your upgrade…",
  signing: "Confirm with passkey...",
  ask: (number: number, total: number) => `Approval ${number} of ${total}`,
  usePasskey: "Use passkey",
  cancel: "Cancel",
}

export const upgradingCopy = {
  title: "Upgrading…",
  tip: "This usually takes 5 minutes, up to 10 depending on your device.",
  body: "Moving your money to your upgraded wallet",
  moving: "Moving",
  steps: ["Update your account", "Withdraw from old wallet", "Deposit to new wallet"],
  updating: "Updating",
  withdrawing: "Withdrawing",
  updateBody: "Updating your account on the new zk.money",
  keepOpen: { title: "Keep zk.money open", body: restartWarning },
  longer: {
    title: "Taking longer than expected",
    body: "We're still checking your upgrade. You don't need to do anything.",
  },
  longerRing: "Longer than usual",
  stillConfirming: (minutes: number) => `Still confirming · ${minutes} min so far`,
  notify: "Notify me when ready",
  notified: "We'll notify you",
  doneNotice: "Your upgrade is complete.",
  done: "Done",
  inProgress: (minutes: number) => `In progress · about ${minutes} min`,
  left: (minutes: number) => `About ${minutes} min left`,
  didNotComplete: "Did not complete",
}

export const leaveCopy = {
  title: "Leave upgrade?",
  body: restartWarning,
  stay: "Stay and finish",
  stop: "Stop upgrade",
}

export const upgradeDoneCopy = {
  title: "Upgrade complete",
  body: (balance: string) =>
    `You can now use your balance of ${balance} again for private payments.`,
  updated: "Your account is up to date.",
  unlocked: "NOW UNLOCKED",
  newFeatures: "New features",
  button: "Go to wallet",
}

export const stoppedCopy = {
  title: "Your upgrade didn't finish",
  body: "You left before it was ready. Your balance is safe. Start again to upgrade.",
  balance: "Your balance, unchanged",
  facts: ["Nothing left your wallet", "Same balance, same tag"],
  again: "Start again",
  withdraw: "Withdraw instead",
}

export const finishCopy = {
  title: "Finish your upgrade",
  body: "Restart the upgrade to finish the remaining steps.",
  banner: {
    title: "The last step did not complete",
    body: "We'll check what went through before asking you to approve anything else.",
  },
  started: "Started",
  resume: "Restart upgrade",
}

export const errorCopy = {
  title: "Something went wrong",
  body: "The upgrade did not complete. Nothing moved and your balance is safe.",
  what: "What happened",
  reference: "Reference",
  retry: "Retry",
  support: "Report this issue",
  halted:
    "The upgrade did not complete and can't continue on its own. Report this issue so the team can look into it.",
  report: {
    idle: "Report this issue",
    sending: "Sending…",
    sent: "Report sent",
    failed: "Couldn't send, try again",
  },
}

export const withdrawChoiceCopy = {
  eyebrow: "WITHDRAW",
  title: "How should your money leave?",
  body: "All your balance leaves zk.money: Spendable, Savings and refunded paylinks.",
  lowBody: (balance: string, fee: string) =>
    `Your balance is ${balance}. The ${fee} fee would use all of it.`,
  zkMoney: {
    title: "Privately, pay with zk.money",
    body: (fee: string) => `Paste an address, and a ${fee} fee from the amount.`,
    value: (receive: string) => `You receive ${receive} · fixed fee`,
    lowBody: (fee: string) => `Not available: the ${fee} fee is more than your balance.`,
    low: (fee: string, balance: string) => `Fee ${fee} · balance ${balance}`,
    feeFailed: "Couldn't read the fee",
    waitingBody: "Opens once v6 is live.",
    waiting: "Waiting for network",
  },
  wallet: {
    title: "Publicly, pay with your wallet",
    body: (fee: string) => `Your wallet pays the ${fee} fee and receives the money, publicly.`,
    lowBody: (fee: string, balance: string) =>
      `Your wallet pays the ${fee} fee and receives the full ${balance}, publicly.`,
    value: (receive: string) => `You receive ${receive} · fee may change`,
  },
  why: "zk.money sends the payment, so nothing on Ethereum ties the address to you. Your wallet signs its own, so it shows in that wallet's activity.",
  free: "Upgrade to new version is free",
  continue: "Continue",
  upgrade: "Upgrade now instead",
}

export const destinationCopy = {
  title: "Withdraw",
  subtitle: "Money from zk.money",
  label: "Paste an Ethereum address you control",
  valid: "Valid Ethereum address",
  validBody: "Ethereum mainnet only. This withdrawal cannot be reversed.",
  invalid: "That isn't a valid Ethereum address",
  check: "I checked this address. Money sent to a wrong address can't be recovered.",
  continue: "Continue",
}

export const reviewCopy = {
  title: "Review your withdrawal",
  walletBody: (wallet: string) =>
    `The network fee is paid in ETH from ${wallet}. Nothing is taken from the amount.`,
  lowBody: "Your balance is smaller than the network fee. Upgrading is free and keeps it.",
  to: "Money goes to",
  otherWallet: "Use another wallet",
  withdrawing: "Withdrawing",
  spendable: "Spendable",
  savings: "Savings",
  fee: "Network fee",
  feeNote: "ETH from your wallet, may change",
  receive: "You receive",
  next: "What happens next?",
  nextEyebrow: "WHAT HAPPENS NEXT",
  zkMoneySteps: [
    ["Confirm with passkey", "Once, for the whole withdrawal"],
    ["Keep zk.money open", "About 3 min while proving completes"],
    ["Money arrives on Ethereum", "About 2 min. Safe to close the app"],
  ] as const,
  walletSteps: (wallet: string) =>
    [
      ["Confirm with passkey", "Once, for the whole withdrawal"],
      ["Keep zk.money open", "About 3 min while proving completes"],
      [`Approve in ${wallet}`, "Then about 2 min on Ethereum"],
    ] as const,
  lowBanner: {
    title: "The fee is more than your balance",
    body: (fee: string, balance: string) =>
      `You pay ${fee} in ETH to receive ${balance}. Upgrading moves it for free.`,
  },
  button: "Confirm with passkey",
  retry: "Try again",
  upgradeInstead: "Upgrade for free",
  withdrawAnyway: (balance: string) => `Withdraw ${balance}`,
}

export const withdrawingCopy = {
  title: "Withdrawing...",
  summary: (amount: string) => `${amount} from an old version`,
  body: "Sending your money to Ethereum",
  onItsWay: (to: string) => `On its way to ${to}`,
  approveBody: (wallet: string) => `Approve the withdrawal in ${wallet}`,
  withdrawing: "Withdrawing",
  proof: "Proof built on this device",
  sendTo: (to: string) => `Send to ${to}`,
  approveIn: (wallet: string) => `Approve in ${wallet}`,
  confirmed: "Confirmed on Ethereum",
  keepOpen: { title: "Keep zk.money open", body: "Leaving now stops the withdrawal." },
  safe: { title: "Safe to close the app", body: "We will finish in the background." },
  footer: "When this finishes it is safe to close the app.",
  sentFooter: "Reopening the app shows this screen until it is done.",
  longerBody: "Ethereum is busy right now",
  longer: {
    title: "Taking longer than expected",
    body: "Your money is safe and no action is needed. We keep trying.",
  },
  waiting: {
    title: "Waiting for you",
    body: (wallet: string) => `Open ${wallet} and approve the withdrawal.`,
  },
  waitingYou: "Waiting for you",
  approveFooter: "You can close zk.money once the withdrawal is confirmed.",
  browser: "your browser",
  sentSoFar: (amount: string) => `${amount} sent so far.`,
}

export const withdrawDoneCopy = {
  title: "Withdrawal complete",
  body: (amount: string, where: string, tag?: string) =>
    `${amount} is in ${where}.${tag ? ` Your tag ${tag} is kept.` : ""}`,
  left: (amount: string) => `${amount} can't be withdrawn yet. Come back later to withdraw it.`,
  view: "View withdrawal",
  viewEach: (n: number) => `View withdrawal ${n}`,
  back: "Back to zk.money",
  notice: "Your withdrawal is complete.",
}

export const transactionsCopy = {
  title: "Your activity",
  body: "Everything on your balance before the upgrade.",
  empty: "No activity yet.",
}
