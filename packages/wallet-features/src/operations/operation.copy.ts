export default {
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
    "old-version-withdraw": {
      live: "Withdrawing",
      failed: "Withdrawal failed",
      busy: "Waiting for your withdrawal to finish",
    },
    "deposit-refund": {
      live: "Refunding",
      failed: "Refund failed",
      busy: "Waiting for your refund to finish",
    },
    "savings": {
      live: "Moving",
      failed: "Move failed",
      busy: "Waiting for your move to finish",
    },
    "backup-move": {
      live: "Moving",
      failed: "Move failed",
      busy: "Waiting for your move to finish",
    },
    "paylink-create": {
      live: "Creating",
      settled: "Paylink created",
      failed: "Paylink not created",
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
      live: "Creating",
      settled: "Request link created",
      failed: "Request link not created",
      busy: "Waiting for your request link",
    },
    "pay-details": {
      live: "Saving",
      failed: "Payment method not saved",
      busy: "Waiting for your payment method to save",
    },
    "split": {
      live: "Creating",
      settled: "Split link created",
      failed: "Split link not created",
      busy: "Waiting for your split link",
    },
    "split-update": {
      live: "Updating",
      settled: "Split link updated",
      failed: "Split link not updated",
      busy: "Waiting for your split link to update",
    },
    "split-cancel": {
      live: "Cancelling",
      settled: "Split link cancelled",
      failed: "Split link not cancelled",
      busy: "Waiting for your split link to cancel",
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
  },
  failure: {
    interrupted: "The tab closed before it was sent.",
    dropped: "The network turned it down.",
    thrown: "It didn't go through.",
    kept: " The amount is still in your balance.",
  },
  requestLink: {
    interrupted: "The tab closed before it was sent. Share again for a new link.",
    dropped: "The network turned it down. Share again for a new link.",
    thrown: "It didn't go through. Share again for a new link.",
  },
  migrationArrival: "Nothing moved. You can try again.",
  busy: "Another payment in progress…",
  moves: {
    toNewAccount: "{amount} to your new account",
    fromPreviousAccount: "{amount} from your previous account",
  },
} as const
