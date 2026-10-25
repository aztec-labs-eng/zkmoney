/**
 * Every string of the v5 → v6 cutover screens, verbatim from the Figma "Migration" page
 * (LobEQ1bmcPDw0ahexKy1iI). Two typos in the frames are corrected here: "widthdrawal" and
 * "pays the a $1.65 fee".
 */

/** Figma 375:29151 / 409:33371 and the M1 sheet 375:29315 / 409:33478. */
export const maintenanceCopy = {
  title: "We're upgrading",
  body: "zk.money is offline while we move to the new version. Your funds are safe.",
  balance: "Your balance during the upgrade",
  remaining: "Remaining time",
  started: (time: string) => `Started ${time}, your time`,
  back: (time: string) => `Back around ${time}`,
  notify: "Notify me when ready",
  notified: "We'll notify you",
  needFunds: "Need your funds now?",
  sheet: {
    title: "Withdraw funds during upgrade?",
    body: "All your funds move at once to your own wallet: Spendable, Savings and refunded paylinks.",
    eyebrow: "YOU WILL NEED",
    needs: (fee: string) => [
      "The zk.money desktop app",
      `An Ethereum wallet with about ${fee} in ETH for the network fee (may change)`,
    ],
    button: "Get the desktop app",
    wait: "Prefer to wait? ",
    waitLink: "Notify me",
  },
}

/** Figma 350:23847 / 409:33893, and D1 425:2252 during the window. */
export const chooseCopy = {
  title: "Upgrade to keep using zk.money",
  windowTitle: (until: string) => `Upgrading until ${until}`,
  stamp: "About 5 min",
  waitingStamp: "Waiting for network",
  balance: "Your balance",
  spendable: "Spendable",
  savings: "Savings",
  note: "Unclaimed paylinks have been refunded to your balance.",
  windowNote: "Your balance is safe and will be waiting on v6.",
  pills: ["Faster deposits", "Faster withdrawals", "Higher limits"],
  upgrade: "Upgrade now",
  withdraw: "Withdraw funds instead",
}

/** Figma 388:30582 / 409:33997. */
export const moveFundsCopy = {
  title: "Move your funds",
  body: "Use your passkey to transfer funds to the new zk.money. About 5 min.",
  moving: "Moving",
  next: "What happens next?",
  nextEyebrow: "WHAT HAPPENS NEXT",
  steps: [
    ["Confirm with passkey twice", "Once per transaction"],
    ["Keep zk.money open", "About 3 min while proving completes"],
    ["Upgrade completes", "About 2 min, safe to close the app"],
  ] as const,
  button: "Confirm with passkey",
}

/** The sheet over a working flow (Figma 409:36603, 409:36710, 409:37091). */
export const workingCopy = {
  preparing: "Preparing transaction…",
  signing: "Confirm with passkey...",
  cancel: "Cancel",
}

/** Figma 389:31309, 409:34464, 409:34205, 423:2188. */
export const upgradingCopy = {
  title: "Upgrading...",
  body: "Moving your funds to a better zk.money",
  moving: "Moving",
  steps: ["Withdraw from old wallet", "Deposit to new wallet", "Update your account"],
  withdrawing: "Withdrawing",
  keepOpen: { title: "Keep zk.money open", body: "Leaving now stops the upgrade." },
  safe: { title: "Safe to close the app", body: "We will finish in the background." },
  longer: {
    title: "Taking longer than expected",
    body: "Your funds are safe and no action is needed. We keep trying.",
  },
  longerBody: "Ethereum is busy right now",
  longerRing: "Longer than usual",
  footer: "When this finishes it is safe to close the app.",
  longerFooter: "Reopening the app shows this screen until it is done.",
  notify: "Notify me when ready",
  done: "Done",
  inProgress: (minutes: number) => `In progress · about ${minutes} min`,
  left: (minutes: number) => `About ${minutes} min left`,
  stillConfirming: (minutes: number) => `Still confirming · ${minutes} min so far`,
  didNotComplete: "Did not complete",
}

/** Figma 389:31506 / 409:34339 and W6b 392:2657 / 424:2604. */
export const leaveCopy = {
  upgrade: {
    title: "Leave upgrade?",
    body: "If you stop now, you'll need to restart the upgrade later. Don't worry, your balance is secure.",
    stay: "Stay and finish",
    stop: "Stop upgrade",
  },
  withdrawal: {
    title: "Cancel withdrawal?",
    body: "If you stop now, you'll need to restart the withdrawal later. Your balance stays in zk.money until it is sent.",
    stay: "Stay and finish",
    stop: "Cancel withdrawal",
  },
}

/** Figma 389:31770 / 409:35096. */
export const upgradeDoneCopy = {
  title: "Upgrade complete",
  body: (balance: string) =>
    `You can now use your balance of ${balance} again for private payments.`,
  unlocked: "NOW UNLOCKED",
  pills: ["Faster deposits", "Faster withdrawals", "Higher limits", "New features"],
  button: "Go to wallet",
}

/** Figma 401:1947 / 409:38283. */
export const stoppedCopy = {
  title: "Your upgrade didn't finish",
  body: "You left before it was ready. Your balance is safe. Start again to upgrade.",
  balance: "Your balance, unchanged",
  facts: ["Nothing left your wallet", "Same balance, same tag"],
  again: "Start again",
  withdraw: "Withdraw funds instead",
}

/** Figma 401:2054 / 425:2030. */
export const finishCopy = {
  title: "Finish your upgrade",
  body: "Your funds left the old wallet but the last step did not complete. They are safe. Resume to finish.",
  banner: {
    title: "The last step did not complete",
    body: "Nothing is lost. Resume and we pick up where it stopped.",
  },
  resume: "Resume",
}

/** Figma 409:37782 / 442:1105. */
export const errorCopy = {
  title: "Something went wrong",
  body: "The upgrade did not complete. Nothing moved and your balance is safe.",
  what: "What happened",
  reference: "Reference",
  time: "Time",
  retry: "Retry",
  support: "Contact support",
}

/** Figma 394:2165 / 426:1941, E1 400:1940 / 426:2056, E3 398:2009 / 426:2135. */
export const withdrawChoiceCopy = {
  eyebrow: "WITHDRAW",
  title: "How should your funds leave?",
  body: "All your balance leaves zk.money: Spendable, Savings and refunded payment links.",
  lowBody: (balance: string, fee: string) =>
    `Your balance is ${balance}. The ${fee} fee would use all of it.`,
  zkMoney: {
    title: "Privately, pay with zk.money",
    body: (fee: string) => `Paste an address, and a ${fee} fee from the amount.`,
    value: (receive: string) => `You receive ${receive} · fixed fee`,
    waitingBody: (time: string) => `Opens once v6 is live, about ${time}.`,
    waiting: "Waiting for network",
    lowBody: (fee: string) => `Not available: the ${fee} fee is more than your balance.`,
    low: (fee: string, balance: string) => `Fee ${fee} · balance ${balance}`,
  },
  wallet: {
    title: "Publicly, pay with your wallet",
    body: (fee: string) => `Your wallet pays the ${fee} fee and receives the funds, publicly.`,
    lowBody: (fee: string, balance: string) =>
      `Your wallet pays the ${fee} fee and receives the full ${balance}, publicly.`,
    value: (receive: string) => `You receive ${receive} · fee may change`,
  },
  why: "zk.money sends the transaction, so nothing on Ethereum ties the address to you. Your wallet signs its own, so it shows in that wallet's history.",
  free: "Upgrade to new version is free",
  continue: "Continue",
  upgrade: "Upgrade now instead",
}

/** Figma 392:2145 / 424:1964. */
export const destinationCopy = {
  title: "Withdraw",
  subtitle: "Funds from zk.money",
  label: "Paste an Ethereum address you control",
  valid: "Valid Ethereum address",
  validBody: "Ethereum mainnet only. This withdrawal cannot be reversed.",
  invalid: "That isn't a valid Ethereum address",
  check: "I checked this address. Funds sent to a wrong address cannot be recovered.",
  continue: "Continue",
}

/** Figma W4 392:2317 / 424:2108, F1 Review 392:3064 / 424:3137, E2 400:1998 / 425:2352. */
export const reviewCopy = {
  title: "Review your withdrawal",
  walletBody: (wallet: string) =>
    `Gas is paid in ETH from ${wallet}. Nothing is taken from the amount.`,
  lowBody: "Your balance is smaller than the network fee. Upgrading is free and keeps it.",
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
    ["Funds arrive on Ethereum", "About 2 min. Safe to close the app"],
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
  upgradeInstead: "Upgrade for free instead",
  withdrawAnyway: (balance: string) => `Withdraw ${balance}`,
}

/** Figma W6 392:2569, W7 392:2757, W7b 424:2798, F1 Approve 392:3204. */
export const withdrawingCopy = {
  title: "Withdrawing...",
  body: "Sending your funds to Ethereum",
  onItsWay: (to: string) => `On its way to ${to}`,
  approveBody: (wallet: string) => `Approve the transfer in ${wallet}`,
  withdrawing: "Withdrawing",
  proof: "Proof built on this device",
  sendTo: (to: string) => `Send to ${to}`,
  approveIn: (wallet: string) => `Approve in ${wallet}`,
  confirmed: "Confirmed on Ethereum",
  keepOpen: { title: "Keep zk.money open", body: "Leaving now stops the withdrawal." },
  waiting: {
    title: "Waiting for you",
    body: (wallet: string) => `Open ${wallet} and approve the transfer.`,
  },
  waitingYou: "Waiting for you",
  approveFooter: "You can close zk.money once the transfer is confirmed.",
  browser: "your browser",
}

/** Figma W8 409:37205 / 424:2891 and F1 Done 392:3292 / 424:3380. */
export const withdrawDoneCopy = {
  title: "Withdrawal complete",
  body: (amount: string, wallet: string, address: string, tag: string) =>
    `${amount} is in ${wallet} (${address}). Your tag ${tag} is kept.`,
  view: "View transaction",
  back: "Back to zk.money",
}

/** The passkey stand-in frames hold the system prompt; nothing of theirs renders in the wallet. */
export const PASSKEY_FRAME = "Passkey"
