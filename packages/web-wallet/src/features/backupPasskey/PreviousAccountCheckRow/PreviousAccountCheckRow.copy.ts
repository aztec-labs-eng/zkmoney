export default {
  label: "Previous account",
  check: "Check previous account",
  checking: "Checking…",
  move: "Move them",
  separator: " · ",
  withDetail: "{line} {detail}",
  found: "Found on your previous account: {held}.",
  both: "{first} and {second}",
  inSavings: "{amount} in Savings",
  savingsUnpriced: "funds in Savings",
  line: {
    unread:
      "Funds sent to the account you used before your backup passkey stay there until you move them.",
    empty: "Nothing is on your previous account.",
    incomplete: "Could not finish checking your previous account.",
    backupUnclaimed: "Funds may be waiting on your previous account.",
    moving: "Moving your previous account's funds…",
  },
  detail: {
    backupUnclaimed: "Sign in with your first passkey to check it.",
    resume: "Your backup passkey is still being set up.",
    backupSession: "Sign in with your first passkey to move them.",
    refused: "They could not be moved in one go.",
    stuck: "They can't be moved from the wallet yet.",
    failed: "Could not move them.",
  },
} as const
