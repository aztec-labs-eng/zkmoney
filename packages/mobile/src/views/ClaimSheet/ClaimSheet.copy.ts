/** `{amount}` is dollars, `{tag}` a tag without its @, `{time}` a wait as `4:05`, and `{note}` the sender's note. */
export const copy = {
  /** The head's title until the amount is known. */
  title: "Paylink",
  from: "From @{tag}",
  /** The sender's note, on a tile under the head. VoiceOver reads it without the quotes. */
  note: "“{note}”",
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
  noAccount: {
    body: "Open this paylink in your browser to claim it on zk.money.",
    /** Scanned or pasted: there is no link to hand to the browser. */
    noBrowser: "Log in to zk.money to claim this paylink.",
    button: "Open in browser",
  },
  /** While the claim runs, as the pay sheet says it. */
  beat: {
    landing: "Waiting for your last payment to land…",
    preparing: "Preparing transaction…",
    passkey: "Confirm with your passkey",
    proving: "Proving privately…",
    sending: "Sending to the network…",
  },
  received: {
    title: "Money received",
    body: "Received {amount} from @{tag}.",
    /** When the registry names no sender. */
    bodyNoTag: "Received {amount}.",
    done: "Done",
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
  unreadable: {
    title: "Can't read this paylink",
    body: "Check that you have the whole link, then open it again.",
  },
  emailLocked: {
    title: "Can't claim this paylink",
    body: "This paylink is locked to an email address, which zk.money no longer supports. Ask the sender to cancel it and send a new one.",
  },
  close: "Close",
}
