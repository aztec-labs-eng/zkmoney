/** The upgrade's strings, verbatim from the Figma "Migration" page (LobEQ1bmcPDw0ahexKy1iI). */

const COUNT = ["", "once", "twice", "three times", "four times", "five times", "six times"]
const times = (n: number) => COUNT[n] ?? `${n} times`

/** Figma 350:23847 / 409:33893. */
export const chooseCopy = {
  title: "Upgrade to keep using zk.money",
  stamp: "About 5 min",
  balance: "Your balance",
  note: "Unclaimed paylinks have been refunded to your balance.",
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
  /** The steps for the passkey confirmations still to give. */
  steps: (approvals: number): (readonly [string, string])[] => [
    ...(approvals > 0
      ? [
          [
            `Confirm with passkey ${times(approvals)}`,
            approvals > 1 ? "Once per transaction" : "Once, for the whole upgrade",
          ] as const,
        ]
      : []),
    ["Keep zk.money open", "About 3 min while proving completes"],
    ["Upgrade completes", "About 2 min, safe to close the app"],
  ],
  button: "Confirm with passkey",
  /** No approval is left to give. */
  start: "Upgrade now",
}

/** The sheet over a working run (Figma 409:36603, 409:36710). */
export const workingCopy = {
  preparing: "Preparing transaction…",
  signing: "Confirm with passkey...",
  /** The run waits for the tap that opens its next passkey prompt. */
  ask: (number: number, total: number) => `Approval ${number} of ${total}`,
  usePasskey: "Use passkey",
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
  footer: "When this finishes it is safe to close the app.",
  sentFooter: "Reopening the app shows this screen until it is done.",
  done: "Done",
  inProgress: (minutes: number) => `In progress · about ${minutes} min`,
  left: (minutes: number) => `About ${minutes} min left`,
  didNotComplete: "Did not complete",
}

/** Figma 389:31506 / 409:34339. */
export const leaveCopy = {
  title: "Leave upgrade?",
  body: "If you stop now, you'll need to restart the upgrade later. Don't worry, your balance is secure.",
  /** Every proof is done, so a leave pauses the run. */
  sendingBody: "Your upgrade will pause. Your funds are safe. Open zk.money again to finish it.",
  stay: "Stay and finish",
  stop: "Stop upgrade",
}

/** Figma 389:31770 / 409:35096. */
export const upgradeDoneCopy = {
  title: "Upgrade complete",
  body: (balance: string) =>
    `You can now use your balance of ${balance} again for private payments.`,
  unlocked: "NOW UNLOCKED",
  newFeatures: "New features",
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

/** Figma 401:2054 / 425:2030. Funds may have moved only in part, so they "started moving". */
export const finishCopy = {
  title: "Finish your upgrade",
  body: "Your funds started moving but the last step did not complete. They are safe. Resume to finish.",
  banner: {
    title: "The last step did not complete",
    body: "Nothing is lost. Resume and we pick up where it stopped.",
  },
  started: "Started",
  resume: "Resume",
}

/** Figma 409:37782 / 442:1105. */
export const errorCopy = {
  title: "Something went wrong",
  body: "The upgrade did not complete. Nothing moved and your balance is safe.",
  what: "What happened",
  reference: "Reference",
  retry: "Retry",
  support: "Contact support",
}
