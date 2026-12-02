/** A split share's pay sheet, which the bell and Activity open for a share the account was tagged in. */
export default {
  balance: "Balance: {amount}",
  paid: "You paid {amount}",
  seen: "{tag} will see your share of {note} as paid.",
  /** Proposed: a share with no note. */
  seenUntitled: "{tag} will see your share as paid.",
} as const
