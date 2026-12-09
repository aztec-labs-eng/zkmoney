export default {
  /**
   * Per flow: `live` titles the row while it runs, before the summary ("Sending", "$25 to @alice"),
   * and labels the working beat while it runs as a child operation; `settled` titles the settled
   * row, where one is due; `busy` labels a transaction button while this runs.
   */
  flows: {
    "send": {
      live: "Sending",
      settled: "Sent",
      failed: "Send failed",
      busy: "Waiting for your send to finish",
    },
    "withdraw": {
      live: "Withdrawing",
      failed: "Withdrawal failed",
      busy: "Waiting for your withdrawal to finish",
    },
    "savings": {
      live: "Moving",
      failed: "Move failed",
      busy: "Waiting for your move to finish",
    },
    // Proposed: a backup add's move send.
    "backup-move": {
      live: "Moving",
      failed: "Move failed",
      busy: "Waiting for your move to finish",
    },
    "paylink-create": {
      live: "Creating",
      settled: "Paylink created",
      failed: "Paylink failed",
      busy: "Waiting for your new paylink to be created",
    },
    "paylink-claim": {
      live: "Receiving",
      settled: "Received",
      failed: "Claim failed",
      busy: "Waiting for your paylink claim to finish",
    },
    "paylink-claim-l1": {
      live: "Withdrawing",
      failed: "Withdrawal failed",
      busy: "Waiting for your withdrawal to finish",
    },
    "paylink-reclaim": {
      live: "Recovering",
      settled: "Paylink recovered",
      failed: "Recovery failed",
      busy: "Waiting for your paylink recovery to finish",
    },
    "deposit": {
      live: "Preparing",
      failed: "Deposit address failed",
      busy: "Waiting for your deposit address",
    },
    "request-link": {
      live: "Publishing",
      settled: "Request link ready",
      failed: "Request link not published",
      busy: "Waiting for your request link",
    },
    "pay-details": {
      live: "Saving",
      settled: "Other ways to pay saved",
      failed: "Other ways to pay not saved",
      busy: "Waiting for your other ways to pay to save",
    },
    "split": {
      live: "Publishing",
      settled: "Split ready",
      failed: "Split not published",
      busy: "Waiting for your split",
    },
    "migration": {
      live: "Upgrading",
      failed: "Upgrade failed",
      busy: "Waiting for your upgrade",
    },
    "migration-arrival": {
      live: "Publishing your new address",
      failed: "Couldn't publish your new address",
      busy: "Waiting for your new address",
    },
    "doubler-play": {
      live: "Flipping",
      settled: "Flipped",
      failed: "Flip failed",
      busy: "Waiting for your flip",
    },
    "doubler-claim": {
      live: "Claiming your winnings",
      settled: "Winnings received",
      failed: "Couldn't claim your winnings",
      busy: "Waiting for your winnings",
    },
    // Background: nothing lists it. It moves winnings someone else's settle left on a bet account.
    "doubler-sweep": {
      live: "Moving winnings",
      failed: "Couldn't move winnings",
      busy: "Waiting for your winnings",
    },
    "doubler-open": {
      live: "Opening a game",
      settled: "Game open",
      failed: "Couldn't open the game",
      busy: "Waiting for your game to open",
    },
    // Proposed copy, pending review.
    "doubler-withdraw-pot": {
      live: "Withdrawing your pot",
      settled: "Pot withdrawn",
      failed: "Couldn't withdraw the pot",
      busy: "Waiting for your pot",
    },
    // Proposed copy, pending review.
    "doubler-settle": {
      live: "Settling the last flip",
      settled: "Flip settled",
      failed: "Couldn't settle the flip",
      busy: "Waiting for the flip to settle",
    },
    // Proposed copy, pending review.
    "doubler-expire": {
      live: "Moving the pot into the treasury",
      settled: "Pot moved into the treasury",
      failed: "Couldn't move the pot",
      busy: "Waiting for the pot to move",
    },
    // Proposed copy, pending review.
    "doubler-withdraw": {
      live: "Withdrawing treasury",
      settled: "Treasury withdrawn",
      failed: "Couldn't withdraw the treasury",
      busy: "Waiting for your treasury withdrawal",
    },
  },
  /** A failure's row text, after its summary. */
  failure: {
    interrupted: "The tab closed before it was sent.",
    dropped: "The network turned it down.",
    thrown: "It didn't go through.",
    /** Added where the amount came out of the balance, so the user hears it is still there. */
    kept: " The amount is still in your balance.",
  },
  /** A request link's failure: its link was never published, so sharing again makes a new one. */
  requestLink: {
    interrupted: "The tab closed before it was sent. Share again for a new link.",
    dropped: "The network turned it down. Share again for a new link.",
    thrown: "It didn't go through. Share again for a new link.",
  },
  /** An arrival address runs before the burn: nothing moved, and the move is offered again. */
  migrationArrival: "Nothing moved. You can try again.",
  /** A transaction button's label while a transaction proves that no flow names. */
  busy: "Another transaction in progress…",
  /** A backup add's move send as an operation's one line, after its verb ("Moving"). */
  moves: {
    // Proposed: a chunk the move sends to the two-key account.
    toNewAccount: "{amount} to your new account",
    // Proposed: a chunk Settings → Account history moves from the previous account.
    fromPreviousAccount: "{amount} from your previous account",
  },
} as const
