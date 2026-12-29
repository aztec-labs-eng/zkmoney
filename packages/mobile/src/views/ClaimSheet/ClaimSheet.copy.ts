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
  /** Over Try again, when the reads missed when the link opens or what it pays for. */
  unread: { title: "Can't check this paylink", body: "Check your connection, then try again." },
  /** Reads the link again, after the reads missed. */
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
  /** A sign-up from this paylink was interrupted. */
  resume: "You started an account with this paylink. Log in to finish setting it up.",
  /** No account on the phone. */
  signUp: {
    /** The paylink's golden ticket pays for any free @tag. */
    ticket: "Your paylink comes with a free @tag. Pick any name you like.",
    /** No ticket applies, and the paylink's note pays the @tag's price. */
    paid: "This paylink pays for your account and its @tag. No deposit needed.",
    /** The paylink pays nothing toward the account: it is claimed once the account exists. */
    claimAfter: "Create a zk.money account, then claim this paylink to it.",
    /** `{amount}` is what the new account holds once the claim lands. */
    receive: "Your balance after: {amount}.",
    /** A paylink with no voucher can't pay for its own claim. */
    noVoucher:
      "This paylink can't pay for its own claim. You can claim it once your @tag is registered, after your first Add money.",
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
  /** While the account's own claim of a paylink that paid for its @tag runs. */
  claiming: "Claiming…",
  /** The account's own claim landed. `{amount}` is what the account got. */
  claimed: {
    received: "Received {amount} from @{tag}",
    receivedNoTag: "Received {amount}",
    title: "Paylink claimed",
    /** While the network sweeps the registration's deposit, as the web says it. `{tag}` is the new account's. */
    registering: "Registering @{tag}. Waiting for the network to sweep the deposit.",
  },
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
  /** A new account's claim of a paylink with no voucher, before its @tag reaches the network. */
  unregistered: {
    title: "Not claimable yet",
    body: "Your account can claim this paylink once your @tag is registered. Add money to register it, then try again. The money is still in the paylink.",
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
    paylink: "Paylink",
    tag: "@tag price",
    free: "Free",
    network: "Network fee",
    balance: "Your balance after",
    /** `{tag}` is the new account's tag. */
    claim: "Claim @{tag} and {amount}",
  },
  close: "Close",
}
