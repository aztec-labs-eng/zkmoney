import { copy as paymentCopy } from "../../logic/payment/payment.copy.ts"

/** `{amount}` is dollars, `{tag}` a tag without its @, and `{time}` a wait as `4:05`. */
export const copy = {
  /** The head's title until the amount is known. */
  title: "Paylink",
  from: "From @{tag}",
  reading: "Reading the paylink…",
  claim: "Claim",
  claimAmount: "Claim {amount}",
  /** Over Claim, off, while the page checks when the link opens. */
  windowChecking: "Checking when this link can be claimed…",
  /** Over Try again, when the reads missed when the link opens. */
  windowUnread: "Couldn't check when this link can be claimed.",
  /** Reads the link again, after the reads missed when it opens. */
  readAgain: "Try again",
  waiting: {
    title: "Not open yet",
    body: "This paylink can be claimed in {time}.",
    /** Under the countdown, which stays at 0:00 until the block that opens the window lands. */
    reason: "New links wait a moment so the sender can cancel a mistake.",
  },
  logIn: {
    body: "Log in as @{tag} to claim this paylink to your wallet.",
    button: "Log in",
  },
  /** No account on the phone. */
  signUp: {
    /** The paylink's golden ticket pays for any free @tag. */
    ticket: "Your paylink comes with a free @tag. Pick any name you like.",
    /** No ticket applies: the paylink pays for the drawn @tag, or the person pays for their own. */
    paid: "This paylink pays for your account with a @tag picked for you, or you can choose your own.",
    /** The paylink pays nothing toward the account: it is claimed once the account exists. */
    claimAfter: "Create a zk.money account, then claim this paylink to it.",
    /** `{amount}` is what the new account holds once the claim lands. */
    receive: "Your balance after: {amount}.",
    /** Over Try again, when a read that decides what the paylink pays for failed. */
    unread: "Couldn't check this paylink.",
    button: "Create account",
  },
  noAccount: {
    body: "Open this paylink in your browser to claim it on zk.money.",
    /** Scanned or pasted: there is no link to hand to the browser. */
    noBrowser: "Log in to zk.money to claim this paylink.",
    button: "Open in browser",
  },
  /** While the claim runs, as the pay sheet says it. */
  beat: paymentCopy.beat,
  taken: {
    title: "Already claimed",
    body: "Someone claimed this paylink, or the sender cancelled it. No money moved.",
  },
  expired: {
    title: "Paylink expired",
    body: "This paylink can't be claimed anymore. The money went back to the sender.",
  },
  retired: {
    title: "Paylink can't be claimed",
    body: "This paylink was made on an earlier version of zk.money. Ask the sender for a new one.",
  },
  failed: {
    title: "Claim didn't go through",
    body: "The money is still in the paylink. Try again in a moment.",
    retry: "Try again",
  },
  unreadable: {
    title: "Can't read this paylink",
    body: "Check that you have the whole link, then open it again.",
  },
  emailLocked: {
    title: "Can't claim this paylink",
    body: "This paylink is locked to an email address, which zk.money no longer supports. Ask the sender to cancel it and send a new one.",
  },
  /** Step three of a sign-up the paylink pays for: the split its claim commits to. */
  review: {
    tag: "@tag price",
    free: "Free",
    network: "Network fee",
    balance: "Your balance after",
    /** `{tag}` is the new account's tag. */
    claim: "Claim @{tag} and {amount}",
  },
  close: "Close",
}
